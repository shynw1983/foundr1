import { sql } from "./db";
import type { SocialInsuranceGrade } from "./social-insurance-grades";
import { legacySocialInsurancePrefectures } from "./social-insurance-prefectures.ts";

export async function getStoreSocialInsuranceGrades(storeIds: string[]) {
  const gradesByStore = new Map<string, SocialInsuranceGrade[]>();
  if (!storeIds.length) return gradesByStore;

  const rows = await sql`
    select stores.id as "storeId", grades.standard_monthly_amount as amount, grades.grade,
      tables.effective_from::text as "effectiveFrom"
    from stores
    cross join (values (${JSON.stringify(legacySocialInsurancePrefectures)}::jsonb)) names(aliases)
    join social_insurance_table_rows grades
      on coalesce(names.aliases ->> grades.prefecture, grades.prefecture)
       = coalesce(names.aliases ->> stores.social_insurance_prefecture, stores.social_insurance_prefecture)
    join social_insurance_tables tables on tables.id = grades.table_id
    where stores.id::text = any(${storeIds}::text[]) and tables.is_active
    order by tables.effective_from desc, grades.sort_order
  `;
  for (const row of rows) {
    const storeId = String(row.storeId);
    const grades = gradesByStore.get(storeId) ?? [];
    grades.push({
      amount: Number(row.amount),
      grade: String(row.grade),
      effectiveFrom: String(row.effectiveFrom)
    });
    gradesByStore.set(storeId, grades);
  }
  return gradesByStore;
}
