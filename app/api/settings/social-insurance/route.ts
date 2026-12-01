import { parseSocialInsuranceWorkbook } from "../../../../lib/social-insurance-workbook";
import { requireMasterOsSession, requireOsSession } from "../../../../lib/api-auth";
import { writeAuditLog } from "../../../../lib/audit-log";
import { sql } from "../../../../lib/db";

type UploadPayload = {
  fileName?: string;
  fileBase64?: string;
  fiscalYear?: number | string;
};

export async function GET() {
  const session = await requireOsSession();
  if (!session) return Response.json({ error: "権限がありません。" }, { status: 403 });

  const tables = await sql`
    select
      social_insurance_tables.id::text,
      social_insurance_tables.fiscal_year as "fiscalYear",
      social_insurance_tables.title,
      social_insurance_tables.source_file_name as "sourceFileName",
      social_insurance_tables.effective_from as "effectiveFrom",
      social_insurance_tables.child_support_effective_from as "childSupportEffectiveFrom",
      social_insurance_tables.is_active as "isActive",
      social_insurance_tables.created_at as "createdAt",
      count(social_insurance_table_rows.id)::int as "rowCount"
    from social_insurance_tables
    left join social_insurance_table_rows
      on social_insurance_table_rows.table_id = social_insurance_tables.id
    group by social_insurance_tables.id
    order by social_insurance_tables.fiscal_year desc, social_insurance_tables.created_at desc
  `;

  return Response.json({ tables });
}

export async function POST(request: Request) {
  const session = await requireMasterOsSession();
  if (!session) return Response.json({ error: "権限がありません。" }, { status: 403 });

  const body = await request.json().catch(() => ({})) as UploadPayload;
  const fileBase64 = String(body.fileBase64 ?? "");
  if (!fileBase64) return Response.json({ error: "社会保険料表ファイルを選択してください。" }, { status: 400 });

  let parsed: ReturnType<typeof parseSocialInsuranceWorkbook>;
  try {
    parsed = parseSocialInsuranceWorkbook(fileBase64, body.fiscalYear);
  } catch (error) {
    return Response.json({ error: error instanceof Error ? error.message : "社会保険料表を読み取れませんでした。" }, { status: 400 });
  }

  const targetTable = sql`
    select id from social_insurance_tables where fiscal_year = ${parsed.fiscalYear}
    order by is_active desc, created_at desc, id limit 1
  `;
  const upsertTable = sql`
    insert into social_insurance_tables (
      id,
      fiscal_year,
      title,
      source_file_name,
      effective_from,
      child_support_effective_from,
      is_active,
      uploaded_by
    )
    values (
      coalesce((${targetTable}), gen_random_uuid()),
      ${parsed.fiscalYear},
      ${parsed.title},
      ${body.fileName ?? null},
      ${`${parsed.fiscalYear}-03-01`}::date,
      ${`${parsed.fiscalYear}-04-01`}::date,
      true,
      ${session.id}
    )
    on conflict (id)
    do update set
      title = excluded.title,
      source_file_name = excluded.source_file_name,
      effective_from = excluded.effective_from,
      child_support_effective_from = excluded.child_support_effective_from,
      is_active = true,
      uploaded_by = excluded.uploaded_by,
      created_at = now()
    returning id::text
  `;
  const deleteOldRows = sql`
    delete from social_insurance_table_rows
    where table_id = (${targetTable})
  `;
  const writes = [
    sql`select pg_advisory_xact_lock(hashtext('social_insurance_tables'), ${parsed.fiscalYear}::integer)`,
    upsertTable,
    deleteOldRows
  ];
  for (let index = 0; index < parsed.rows.length; index += 500) {
    const chunk = parsed.rows.slice(index, index + 500);
    writes.push(sql`
      insert into social_insurance_table_rows (
        table_id,
        prefecture,
        grade,
        standard_monthly_amount,
        reward_min,
        reward_max,
        health_rate_without_care,
        health_rate_with_care,
        child_support_rate,
        pension_rate,
        health_half_without_care,
        health_half_with_care,
        child_support_half,
        pension_half,
        sort_order
      )
      select
        (${targetTable}),
        *
      from unnest(
        ${chunk.map((row) => row.prefecture)}::text[],
        ${chunk.map((row) => row.grade)}::text[],
        ${chunk.map((row) => row.standardMonthlyAmount)}::integer[],
        ${chunk.map((row) => row.rewardMin)}::integer[],
        ${chunk.map((row) => row.rewardMax)}::integer[],
        ${chunk.map((row) => row.healthRateWithoutCare)}::numeric[],
        ${chunk.map((row) => row.healthRateWithCare)}::numeric[],
        ${chunk.map((row) => row.childSupportRate)}::numeric[],
        ${chunk.map((row) => row.pensionRate)}::numeric[],
        ${chunk.map((row) => row.healthHalfWithoutCare)}::numeric[],
        ${chunk.map((row) => row.healthHalfWithCare)}::numeric[],
        ${chunk.map((row) => row.childSupportHalf)}::numeric[],
        ${chunk.map((row) => row.pensionHalf)}::numeric[],
        ${chunk.map((row) => row.sortOrder)}::integer[]
      )
    `);
  }

  const [, upserted] = await sql.transaction(writes);
  const tableId = String(upserted[0].id);

  await writeAuditLog({
    actorEmployeeId: session.id,
    action: "settings.social_insurance.imported",
    targetType: "social_insurance_table",
    targetId: tableId,
    metadata: { fiscalYear: parsed.fiscalYear, rowCount: parsed.rows.length, fileName: body.fileName ?? null },
    request
  });

  return Response.json({ ok: true, tableId, fiscalYear: parsed.fiscalYear, title: parsed.title, rowCount: parsed.rows.length });
}
