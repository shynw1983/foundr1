"use client";
import {useState} from 'react';
import type {buildInventoryComparison, ComparisonCell, ComparisonRow} from '../../../lib/inventory-comparison';
export type InventoryComparison=ReturnType<typeof buildInventoryComparison>;
export function InventoryComparisonPreview({comparison,language}:{comparison:InventoryComparison;language:string}) {
 const [filter,setFilter]=useState('differences');
 const label=(ja:string,cn:string,tw=cn)=>language==='ja'?ja:language==='zh-Hant'?tw:cn;
 const names:Record<string,string>={uber_eats:'Uber',foundr1:'OS',rocket_now:label('Rocket Now','火箭','火箭'),demae_can:label('出前館','出前馆','出前館')};
 const referencePlatform=comparison.referencePlatform??'uber_eats';
 const referenceName=names[referencePlatform]??referencePlatform;
 const cellLabel=(cell:ComparisonCell)=>cell.state==='staged'?label('同期済み・未公開','已同步・未上架','已同步・未上架'):cell.state==='excluded'?(cell.reason==='demae_mapping_missing_held'?label('対応未確認・出前館の在庫を維持','未核实对应关系 · 保留出前館库存','未核實對應關係 · 保留出前館庫存'):label('対象外','不参与同步','不參與同步')):cell.state==='unknown'?({mapping_missing:label('対応未登録','缺少对应关系','缺少對應關係'),read_failed:label('読取失敗','读取失败','讀取失敗'),reading:label('読取中','读取中','讀取中'),not_found:label('状態不明','状态未知','狀態未知')}[cell.reason??'']??label('不明','未知')):cell.state==='available'?label('販売中','可售'):label('売切','缺货','缺貨');
 const unknown=(r:ComparisonRow)=>Object.values(r.cells).some(c=>c.state==='unknown');
 const excluded=(r:ComparisonRow)=>Object.values(r.cells).some(c=>c.state==='excluded');
 const staged=(r:ComparisonRow)=>Object.values(r.cells).some(c=>c.state==='staged');
 const releaseBlocked=(r:ComparisonRow)=>r.referenceAvailable===true&&Object.values(r.cells).some(c=>c.state==='staged'&&!c.releaseReady);
 const columns=['uber_eats','foundr1',...comparison.platforms];
 const unchanged=comparison.rows.filter(r=>r.referenceAvailable!==null&&!r.changes.length&&!unknown(r)&&!excluded(r)&&!staged(r));
 const demaeUnbound=comparison.rows.filter(r=>r.cells.demae_can?.reason==='demae_mapping_missing_held');
 const rows=comparison.rows.filter(r=>filter==='release-blocked'?releaseBlocked(r):filter==='release'?r.changes.some(p=>r.cells[p].state==='staged'):filter==='staged'?staged(r):filter==='unknown'?unknown(r):filter==='excluded'?excluded(r):filter==='differences'?r.changes.length>0:r.changes.includes(filter));
 const render=(data:ComparisonRow[])=><div className="inventory-comparison-list">{data.map(r=><article key={`${r.kind}:${r.targetId}`} className="inventory-comparison-row">
  <div className="inventory-comparison-name">{r.label}<small>{r.kind==='option'?label('オプション','选项','選項'):label('商品','商品')}</small>{r.referenceAvailable===null&&<small>{label('今回は校正しません','本次不参与校正','本次不參與校正')}</small>}</div>
  {columns.map(p=><div key={p} className={r.changes.includes(p)?'inventory-comparison-cell has-change':'inventory-comparison-cell'}><small>{names[p]}{p===referencePlatform?label('（基準）','（基准）','（基準）'):''}</small><span className={`inventory-state-tag is-${r.cells[p].state==='available'?'success':r.cells[p].state==='sold_out'?'error':['excluded','staged'].includes(r.cells[p].state)?'neutral':r.cells[p].reason==='reading'?'info':'warning'}`}>{r.cells[p].state==='available'?'✓':r.cells[p].state==='sold_out'?'−':r.cells[p].reason==='reading'?'◌':['excluded','staged'].includes(r.cells[p].state)?'—':'?'} {cellLabel(r.cells[p])}</span>{r.changes.includes(p)&&<span className="inventory-change-label"> → {r.cells[p].state==='staged'?label('新品を公開','新品上架','新品上架'):r.referenceAvailable?label('販売再開','恢复销售','恢復銷售'):label('無期限の売切','永久缺货','永久缺貨')}</span>}<small>{r.cells[p].state==='staged'&&!r.cells[p].releaseReady&&r.referenceAvailable===true&&(r.cells[p].releaseError||label('公開先を再確認してください','请重新读取并核验上架位置','請重新讀取並核驗上架位置'))}</small><small>{r.cells[p].readAt?new Date(r.cells[p].readAt!).toLocaleTimeString(language,{timeZone:'Asia/Tokyo'}):'—'}</small></div>)}
 </article>)}</div>;
 return <div className="inventory-comparison-preview">
  <h4>{label('全プラットフォームの比較','全平台状态对照','全平台狀態對照')}</h4>
  <p>{Object.entries(comparison.counts).filter(([p])=>p!==referencePlatform).map(([p,n])=>`${names[p]}: ${n}`).join(' · ')} {label('件を変更予定','项待修改','項待修改')}</p>
  <p>{label('新品の公開','新品上架','新品上架')}: {comparison.rows.reduce((n,r)=>n+r.changes.filter(p=>r.cells[p].state==='staged').length,0)} · {label('販売再開','恢复销售','恢復銷售')}: {comparison.rows.reduce((n,r)=>n+r.changes.filter(p=>r.cells[p].state==='sold_out'&&r.referenceAvailable===true).length,0)} · {label('売切に設定','设置缺货','設定缺貨')}: {comparison.rows.reduce((n,r)=>n+r.changes.filter(()=>r.referenceAvailable===false).length,0)}</p>
  {comparison.referenceSkippedCount>0&&<p className="inventory-reference-warning">{label(`${referenceName} で販売状態を確認できない ${comparison.referenceSkippedCount} 件は、今回は校正しません。`,`${referenceName}中 ${comparison.referenceSkippedCount} 项未确认可售／缺货，本次不参与校正。`,`${referenceName}中 ${comparison.referenceSkippedCount} 項未確認可售／缺貨，本次不參與校正。`)}</p>}
  {demaeUnbound.length>0&&<details><summary>{label('対応未確認のため出前館の在庫を維持','未核实对应关系，保留出前館库存','未核實對應關係，保留出前館庫存')} ({demaeUnbound.length})</summary>
    <p>{demaeUnbound.map(row=>row.label).join('、')}</p></details>}
  <label>{label('表示','显示','顯示')} <select value={filter} onChange={e=>setFilter(e.target.value)}>
   <option value="differences">{label('差分のみ','只看差异','只看差異')}</option>
   {columns.filter(p=>p!==referencePlatform).map(p=><option key={p} value={p}>{names[p]} · {comparison.counts[p]}</option>)}
   <option value="release">{label('新品の公開','新品上架','新品上架')} · {comparison.rows.filter(r=>r.changes.some(p=>r.cells[p].state==='staged')).length}</option>
   <option value="release-blocked">{label('公開前の確認が必要','暂不能上架','暫不能上架')} · {comparison.rows.filter(releaseBlocked).length}</option>
   <option value="unknown">{label('不明・読取失敗','未知／读取失败','未知／讀取失敗')} · {comparison.unknown}</option>
   <option value="staged">{label('同期済み・未公開','已同步・未上架','已同步・未上架')} · {comparison.rows.filter(staged).length}</option>
   <option value="excluded">{label('対象外・隔離','隔离／不参与同步','隔離／不參與同步')} · {comparison.rows.filter(excluded).length}</option>
  </select></label>
  {comparison.rows.some(staged)&&<details className="inventory-sync-rules"><summary>{label('未公開の商品について','关于隐藏商品','關於隱藏商品')}</summary><p>{label(`${referenceName} で販売中かつ公開先が確認済みの新品は、確認後に公開します。基準で売切・未確認、または公開先が未確認の項目は非公開のままです。`,`${referenceName}可售且上架位置已核验的新品，将在确认后上架。依据平台缺货、未确认，或上架位置未确认的新品继续隐藏，不影响其他已确认项目。`,`${referenceName}可售且上架位置已核驗的新品，將在確認後上架。依據平台缺貨、未確認，或上架位置未確認的新品繼續隱藏，不影響其他已確認項目。`)}</p></details>}
  {comparison.pending&&<p role="status" className="inventory-state-tag is-info">◌ {label('他社の状態を読み取っています。まだ変更していません。','正在读取其他平台，尚未修改任何状态。','正在讀取其他平台，尚未修改任何狀態。')}</p>}
  {!comparison.pending&&comparison.unknown>0&&<p role="alert" className="inventory-state-tag is-warning">? {label('不明な状態があります。実行前に対応関係・接続を確認し、再読み取りしてください。','存在未知状态，执行前请检查对应关系或平台连接，并重新读取。','存在未知狀態，執行前請檢查對應關係或平台連線，並重新讀取。')}</p>}
  {rows.length?render(rows):<p>{label('この条件に該当する項目はありません。','没有符合此筛选条件的项目。','沒有符合此篩選條件的項目。')}</p>}
  <details><summary>{label('全対象プラットフォームで一致','所有参与平台均一致','所有參與平台均一致')} · {unchanged.length}</summary>{render(unchanged)}</details>
 </div>;
}
