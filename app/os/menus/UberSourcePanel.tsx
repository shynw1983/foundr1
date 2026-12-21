"use client";

import {useEffect,useRef,useState} from 'react';
import {useOsTranslation} from '../components/OsTranslationProvider';
import styles from './UberSourcePanel.module.css';
import {canRetryMenuJob,menuSyncIssue} from '../../../lib/menu-sync-status';
import type {MenuChange} from '../../../lib/uber-menu-diff';
import type {UberRemovalReview} from '../../../lib/uber-menu-authority';
import {meaningfulMenuChanges,menuChangeValue} from '../../../lib/menu-change-display';
import {BridgeExecutionSwitch} from '../components/BridgeExecutionSwitch';
import {MenuJobProgress,type MenuProgress} from './MenuJobProgress';
import {MenuSyncRecovery} from './MenuSyncRecovery';
import {PlatformConnectionRecovery} from '../components/PlatformConnectionRecovery';
import {createStoreRefreshCoordinator} from '../../../lib/store-polling-client';
import {createReadError} from '../../../components/useReadRequest';
import {browserTrafficHeaders,getBrowserTrafficIdentity,type BrowserTrafficIdentity} from '../../../lib/browser-traffic-identity';

type RefreshTrigger='initial'|'periodic'|'manual'|'after_write'|'resume';

type SourceAction=
  |{action:'scan'}
  |{action:'retry';jobId:string}
  |{action:'retry-demae-vps'|'retry-rocket-vps';jobId:string;storeId:string}
  |{action:'approve-removal';reviewToken:string}
  |{action:'approve-removal-for-store';reviewToken:string;storeId:string};

type RemovalReview=UberRemovalReview&{
  storePublication?:{approvedAt:string;expectedCaptureId?:string;queuedAt?:string;failed?:boolean;preflightFailed?:boolean};
};

type OsReadReview = {capturedAt:string;revision:number;renameCount:number;newItemCount:number;blockedCount:number;
  renames:Array<{osId:string;oldName:string;newName:string}>;newItems:Array<{nativeId:string;name:string}>};
type Job={id:string;platform:string;storePublicationCaptureId?:string|null;scopedRetry?:'demae_login_cooldown'|'demae_price_hold'|'rocket_group_timeout'|null;status:string;updated_at:string;last_error:string;revision:string|null;phase:string|null;attempts:number;available_at:string;progress?:MenuProgress;issues?:Array<{sourceKey?:string;code?:string;name?:string}>;retries?:Array<{at:string;error:string;attempts:number}>;heldTargets?:Array<{sourceKey:string;name:string;reason:string}>|null};

type OrderScopeResult={
  kind:'categories'|'category_items'|'item_groups'|'options';
  total:number;verified:number;partialVerified:number;pending:number;processing:number;failed:number;needsReadback:number;blocked:number;unqueued:number;
  blockedScopes?:Array<{name:string}>;
};

type SourceData={
  osReadReview?: OsReadReview|null;
  source:null|{store_id:string;store_name?:string;enabled:boolean;auto_publish:boolean;revision:number;last_checked_at:string|null;last_error:string;demaeManualOnly:boolean;storeOnlyRemovalEnabled?:boolean;storeOnlyRemovalRequired?:boolean;removalReview?:RemovalReview|null};
  runs:Array<{id:string;revision:number;created_at:string;trigger:string;summary:{added:number;observed:number;archived:number;pendingRemoval:number;moved?:number;renamed?:number;repriced?:number;noChanges?:boolean;changes?:MenuChange[];demaeMenuOrder?:'eligible'|'scope_unverified';demaeOrderPlan?:unknown[];storePublication?:{storeId:string;captureCommandId:string};reconciliation?:{queued:number;blocked:Array<{platform?:string;code:string}>}}}>;
  jobs:Job[];jobHistory:Job[];
  successes:Array<{platform:string;revision:string|null;completed_at:string}>;
  devices:Array<{platform:string;last_seen_at:string|null}>;
  nextCheck:string;
  prices:Array<{id:string;kind:string;name:string;mode:'manual'|'automatic';price:number;uberPrice:number}>;
  demaeVpsAvailable?:boolean;
  demaeVpsFull?:boolean;
  demaeAutoOrder?:boolean;
  demaeOrderScope?:'option_group'|'full_menu'|null;
  demaeOrderCoverage?:{revision:number;updatedAt:string;kinds:OrderScopeResult[]}|null;
  orderJob?:{status:string;updated_at:string;last_error:string;revision:string|null;current:boolean}|null;
};
const platformNames:Record<string,string>={uber_eats:'Uber → OS',rocket_now:'Rocket Now',demae_can:'出前館'};
const statusNames:Record<string,string>={pending:'待機中',processing:'処理中',succeeded:'検証済み',failed:'失敗'};
const phaseNames:Record<string,string>={capturing:'Uber 読取中',locating:'接続確認中',preflight:'事前確認中',content:'商品名・価格を同期中',creating:'非公開の商品を作成中',received:'作成結果を確認中',identified:'商品を識別済み',migrating:'選択グループを移行中',relationships:'分類・グループを同期中',retiring:'削除・非公開を反映中',verifying:'保存結果を確認中',blocked:'確認が必要です'};
const platformUrls:Record<string,string>={uber_eats:'https://merchants.ubereats.com',rocket_now:'https://store.rocketnow.co.jp',demae_can:'https://partner.demae-can.com/merchant-admin/'};

const orderScopeLabels:Record<OrderScopeResult['kind'],[string,string,string]>={
  categories:['カテゴリの順序','分类顺序','分類順序'],
  category_items:['カテゴリ内の商品順','分类内商品顺序','分類內商品順序'],
  item_groups:['商品内の選択グループ順','商品内选项组顺序','商品內選項組順序'],
  options:['グループ内の選択肢順','组内选项顺序','組內選項順序']
};

function demaeOrderRunning(data:SourceData|null) {
  return (data?.orderJob?.current===true&&data.orderJob.status==='processing')
    || data?.demaeOrderCoverage?.kinds.some(scope=>scope.processing>0)===true;
}

export function UberSourcePanel({brandId}:{brandId:string}) {
  const {t,language}=useOsTranslation();
  const label=(ja:string,cn:string,tw=cn)=>language==='ja'?ja:language==='zh-Hant'?tw:cn;
  const dateLabel=(value:string)=>new Date(value).toLocaleString(language,{timeZone:'Asia/Tokyo'});
  const [data,setData]=useState<SourceData|null>(null);
  const [error,setError]=useState('');
  const [notice,setNotice]=useState('');
  const [busy,setBusy]=useState(false);
  const [showAll,setShowAll]=useState(false);
  const [identity,setIdentity]=useState<BrowserTrafficIdentity|null>(null);
  const panelRef=useRef<HTMLElement|null>(null);
  const readerRef=useRef<ReturnType<typeof createStoreRefreshCoordinator>|null>(null);
  const requestRefreshRef=useRef<((trigger:RefreshTrigger)=>Promise<void>)|null>(null);
  const refresh=()=>requestRefreshRef.current?.('manual')??Promise.resolve();
  useEffect(()=>{
    setData(null);setNotice('');setError('');setBusy(false);
    if(!brandId)return;
    try{setIdentity(getBrowserTrafficIdentity());}catch{setIdentity(null);}
    const disclosures:HTMLDetailsElement[]=[];
    for(let parent=panelRef.current?.parentElement;parent;parent=parent.parentElement){
      if(parent.tagName==='DETAILS')disclosures.push(parent as HTMLDetailsElement);
    }
    const expanded=()=>disclosures.every(disclosure=>disclosure.open);
    let running=false;
    let nextTrigger:RefreshTrigger='initial';
    const triggerPriority:Record<RefreshTrigger,number>={periodic:0,initial:1,resume:2,manual:3,after_write:4};
    const markTrigger=(trigger:RefreshTrigger)=>{
      if(triggerPriority[trigger]>triggerPriority[nextTrigger])nextTrigger=trigger;
    };
    // This read model has no complete push stream. Only visible active jobs
    // need five-second confirmation; idle state retains minute reconciliation.
    const interval=()=>expanded()&&running?5000:60000;
    const reader=createStoreRefreshCoordinator(async signal=>{
      if(!expanded())return;
      const headers:Record<string,string>={
        'x-foundr1-refresh-trigger':nextTrigger,
        'x-foundr1-page-visibility':document.visibilityState==='hidden'?'hidden':'visible',
        'x-foundr1-active-job':String(running)
      };
      nextTrigger='periodic';
      try{
        const identitySnapshot=getBrowserTrafficIdentity();
        setIdentity(identitySnapshot);
        Object.assign(headers,browserTrafficHeaders(identitySnapshot));
      }catch{setIdentity(null);/* Diagnostics must never block the read. */}
      const response=await fetch(`/api/menus/uber-source?brandId=${encodeURIComponent(brandId)}`,{signal,cache:'no-store',headers});
      if(!response.ok){
        const failure=createReadError(response);
        const value=await response.json().catch(()=>null);
        if(value?.error)failure.message=String(value.error);
        throw failure;
      }
      const value=await response.json() as SourceData;
      if(signal.aborted||readerRef.current!==reader)return;
      running=value.jobs.some(job=>['pending','processing'].includes(job.status))||demaeOrderRunning(value);
      setData(value);setError('');
    },{
      healthyIntervalMs:interval,fallbackIntervalMs:interval,maxFailureIntervalMs:300000,
      onUnauthorized:()=>{setData(null);setNotice('');},
      onError:failure=>setError(failure.message||'連携状態を取得できませんでした。')
    });
    readerRef.current=reader;
    const requestRefresh=(trigger:RefreshTrigger)=>{markTrigger(trigger);return reader.refresh({force:true});};
    requestRefreshRef.current=requestRefresh;
    const resume=()=>{
      if(expanded()&&document.visibilityState!=='hidden'&&navigator.onLine!==false)markTrigger('resume');
    };
    let wasExpanded=expanded();
    const toggle=()=>{
      const isExpanded=expanded();
      if(isExpanded&&!wasExpanded)void requestRefresh('resume');
      else reader.reschedule();
      wasExpanded=isExpanded;
    };
    disclosures.forEach(disclosure=>disclosure.addEventListener('toggle',toggle));
    reader.start({immediate:true});
    for(const event of ['online','focus','pageshow'])window.addEventListener(event,resume);
    document.addEventListener('visibilitychange',resume);
    return()=>{
      disclosures.forEach(disclosure=>disclosure.removeEventListener('toggle',toggle));
      for(const event of ['online','focus','pageshow'])window.removeEventListener(event,resume);
      document.removeEventListener('visibilitychange',resume);
      reader.stop();
      if(readerRef.current===reader){readerRef.current=null;requestRefreshRef.current=null;}
    };
  },[brandId]);
  const submit=async(command:SourceAction)=>{
    const reader=readerRef.current;
    setBusy(true);setNotice('');setError('');
    try {
      const response=await fetch('/api/menus/uber-source',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({brandId,language,...command})});
      const value=await response.json();
      if(readerRef.current!==reader)return;
      if(!response.ok){
        if(response.status===401||response.status===403){reader?.stop();setData(null);}
        if(response.status===409&&['approve-removal-for-store','retry-demae-vps','retry-rocket-vps'].includes(command.action))await requestRefreshRef.current?.('manual');
        throw new Error(value.error??'保存できませんでした。');
      }
      switch(command.action){
        case 'approve-removal-for-store':
          setNotice(label('この店舗への反映を承認し、Uber の再読み取りを予約しました。同じ変更を確認してから配信します。','已批准同步至本店并安排重新读取 Uber。核对变更一致后才会发布。','已批准同步至本店並安排重新讀取 Uber。核對變更一致後才會發佈。'));
          break;
        case 'approve-removal':
          setNotice(label('承認しました。次回の読み取りで同じ変更を確認して反映します。','已批准。下次读取确认变更仍一致后才会应用。','已批准。下次讀取確認變更仍一致後才會套用。'));
          break;
        case 'retry':
          setNotice('このプラットフォームだけ再試行を予約しました。');
          break;
        case 'retry-demae-vps':
          setNotice(label('東京 VPS で出前館の同期を再試行します。','已安排东京 VPS 重试这笔出前館同步。','已安排東京 VPS 重試這筆出前館同步。'));
          break;
        case 'retry-rocket-vps':
          setNotice(label('東京 VPS で Rocket Now の同期を再確認します。','已安排东京 VPS 重新核对 Rocket Now 并继续同步。','已安排東京 VPS 重新核對 Rocket Now 並繼續同步。'));
          break;
        case 'scan':
          setNotice(value.queued?'Uber の読み取りを予約しました。':'読み取りはすでに待機・処理中です。');
      }
      await requestRefreshRef.current?.('after_write');
    }catch(failure){if(readerRef.current===reader)setError(failure instanceof Error?failure.message:'保存できませんでした。');}
    finally{if(readerRef.current===reader)setBusy(false);}
  };
  if(!data?.source && !error)return <span ref={panelRef} hidden/>;
  const source=data?.source;
  const demaeManualOnly=source?.demaeManualOnly===true;
  const demaeAutoOrder=data?.demaeAutoOrder===true;
  const fullOrder=demaeAutoOrder&&data?.demaeOrderScope==='full_menu';
  const coverage=fullOrder?data?.demaeOrderCoverage:null;
  const orderJob=data?.orderJob;
  const orderUnknown=orderJob?.last_error==='demae_order_result_unknown'||coverage?.kinds.some(scope=>scope.needsReadback>0)===true;
  const orderScopeUnverified=data?.runs[0]?.summary.demaeMenuOrder==='scope_unverified';
  const orderWorking=demaeOrderRunning(data);
  const orderFailed=coverage?.kinds.some(scope=>scope.failed>0||scope.needsReadback>0)===true;
  const orderWaiting=coverage?.kinds.some(scope=>scope.pending>0)===true;
  const orderComplete=coverage?.kinds.length===Object.keys(orderScopeLabels).length
    && coverage.kinds.some(scope=>scope.total>0) && coverage.kinds.every(scope=>scope.total===scope.verified);
  const orderState=fullOrder
    ? orderWorking?'processing':orderFailed?'failed':orderWaiting?'pending':orderComplete?'succeeded':'manual'
    : demaeAutoOrder&&!orderScopeUnverified&&orderJob?.current?orderJob.status:'manual';
  const review=source?.removalReview;
  const storePublication=review?.storePublication;
  const storeOnlyRemovalEnabled=source?.storeOnlyRemovalEnabled===true;
  const storeOnlyRemoval=storeOnlyRemovalEnabled||source?.storeOnlyRemovalRequired===true||Boolean(storePublication);
  const storeOnlyRemovalUnavailable=storeOnlyRemoval&&!storeOnlyRemovalEnabled;
  const reviewStoreName=source?.store_name?.trim()||label('この店舗','本店','本店');
  const scopedMenuReview=storeOnlyRemoval&&review?.targets.length===0;
  const reviewApproved=storeOnlyRemoval?storePublication?.approvedAt:review?.approvedAt;
  const reviewCaptureFailed=storeOnlyRemoval&&(storePublication?.preflightFailed===true||storePublication?.failed===true&&!storePublication.queuedAt);
  const active=data?.jobs.some(job=>['pending','processing'].includes(job.status))||orderWorking;
  const failed=data?.jobs.filter(job=>job.status==='failed')??[];
  const jobLabel=(job:Job)=>{
    if (job.status==='succeeded'&&job.heldTargets?.length) return label('一部確認・保留あり','部分完成 · 有待核对项','部分完成 · 有待核對項');
    if(job.status==='processing'&&job.phase==='content')return job.progress?.telemetryVersion===2
      ?label('内容の差分を処理中','正在处理内容差异','正在處理內容差異')
      :label('内容を確認・処理中','正在核对并处理内容','正在核對並處理內容');
    return job.status==='processing'&&job.phase==='ordering'?label('並び順を同期中','正在同步顺序','正在同步順序'):t(job.status==='processing'&&job.phase?phaseNames[job.phase]??statusNames.processing:job.status==='pending'&&job.attempts>0?'自動再試行を待機中':statusNames[job.status]??job.status);
  };
  const noChangeOrderLabel=label('Uber の変更なし・出前館の並び順を確認','Uber 无变更 · 核对出前館顺序','Uber 無變更 · 核對出前館順序');
  const problem=menuSyncIssue(failed[0]?.last_error||source?.last_error,language,{issues:failed[0]?.issues});
  const retryButton=(job:Job)=>canRetryMenuJob(job,data?.jobs.find(row=>row.platform===job.platform)?.id,source?.revision??0)?<button type="button" className="secondary-button compact-button" disabled={busy||active||!source?.enabled} onClick={()=>void submit({action:'retry',jobId:job.id})}>{t('接続・保存結果を確認して再試行')}</button>:null;
  const demaeOrderingInformation=<>{demaeAutoOrder?<>
              {fullOrder?<>
                <p>{label('東京 VPS が Uber のメニューと並び順を照合します。','东京 VPS 按 Uber 菜单核对顺序。','東京 VPS 按 Uber 菜單核對順序。')}</p>
                {coverage?<>
                  <small>{t('取込版')} {coverage.revision} · {dateLabel(coverage.updatedAt)}</small>
                  <ul className={styles.orderCoverage}>{coverage.kinds.map(scope=><li key={scope.kind}>
                    <strong>{label(...orderScopeLabels[scope.kind])}</strong>
                    <small>{label(`確認済み ${scope.verified} / ${scope.total}`,`已核对 ${scope.verified} / ${scope.total}`,`已核對 ${scope.verified} / ${scope.total}`)}
                      {scope.partialVerified>0&&<> · {label(`一部確認 ${scope.partialVerified}`,`部分核对 ${scope.partialVerified}`,`部分核對 ${scope.partialVerified}`)}</>}
                      {scope.pending>0&&<> · {label(`待機 ${scope.pending}`,`等待 ${scope.pending}`,`等候 ${scope.pending}`)}</>}
                      {scope.processing>0&&<> · {label(`処理中 ${scope.processing}`,`处理中 ${scope.processing}`,`處理中 ${scope.processing}`)}</>}
                      {scope.failed>0&&<> · {label(`失敗 ${scope.failed}`,`失败 ${scope.failed}`,`失敗 ${scope.failed}`)}</>}
                      {scope.needsReadback>0&&<> · {label(`保存結果未確認 ${scope.needsReadback}`,`保存结果待核实 ${scope.needsReadback}`,`儲存結果待核實 ${scope.needsReadback}`)}</>}
                      {scope.blocked>0&&<> · {label(`並び替え保留 ${scope.blocked}`,`暂缓排序 ${scope.blocked}`,`暫緩排序 ${scope.blocked}`)}</>}
                      {scope.unqueued>0&&<> · {label(`未予約 ${scope.unqueued}`,`未入队 ${scope.unqueued}`,`未排程 ${scope.unqueued}`)}</>}
                    </small>
                    {Boolean(scope.blockedScopes?.length)&&<details><summary>{label('確認が必要な対象','查看待核对项目','查看待核對項目')}</summary>
                      <small>{scope.blockedScopes?.map(row=>row.name).join('、')}</small>
                    </details>}
                  </li>)}</ul>
                </>:!orderScopeUnverified&&<small>{label('次回の Uber 読み取り後に、今回の並び順を表示します。','下一次读取 Uber 后会显示排序进度。','下一次讀取 Uber 後會顯示排序進度。')}</small>}
              </>:<p>{label('ベーシックトッピングの並び順を東京 VPS で確認・反映します。名称・価格・販売状態は手動で確認してください。','东京 VPS 自动核对基础配料顺序。名称、价格和销售状态仍由人工核对。','東京 VPS 自動核對基礎配料順序。名稱、價格與銷售狀態仍由人工核對。')}</p>}
              {orderScopeUnverified&&<p>{label('今回の読み取りでは並び替え対象の対応を確認できませんでした。','本次读取未能核实排序对象的对应关系。','本次讀取未能核實排序對象的對應關係。')}</p>}
              {orderJob&&<small>{(!orderJob.current||orderScopeUnverified)&&<>{label('前回の並び替え','上次排序','上次排序')} · </>}{orderUnknown?label('保存結果が未確認','保存结果待核实','儲存結果待核實'):t(statusNames[orderJob.status]??orderJob.status)} · {t('取込版')} {orderJob.revision} · {dateLabel(orderJob.updated_at)}</small>}
              {orderUnknown&&<p>{label('出前館の管理画面で、この実行後の並び順を確認してください。','请到出前館后台核对这次执行后的顺序。','請到出前館後台核對這次執行後的順序。')}</p>}
              {orderJob?.last_error==='demae_order_worker_unavailable'&&<p>{label('東京 VPS は 10 分以内に並び替えを受け取れませんでした。','东京 VPS 未在 10 分钟内领取排序任务。','東京 VPS 未在 10 分鐘內領取排序任務。')}</p>}
            </>:<p>{label('出前館の価格反映は手動です。Uber の読み取り後、Android Bridge の「既存メニューの変更を確認」か出前館の管理画面で商品・選択肢の価格を Uber と照合してください。','出前館的价格需要手动更新。读取 Uber 后，请在 Android Bridge 点「既存メニューの変更を確認」，或打开出前館商户后台，逐项对照 Uber 核对商品和选项的价格。','出前館的價格需要手動更新。讀取 Uber 後，請在 Android Bridge 點「既存メニューの変更を確認」，或開啟出前館商戶後台，逐項對照 Uber 核對商品和選項的價格。')}</p>}</>;
  return <section ref={panelRef} id="uber-menu-sync" className={`menu-publish-preview ${styles.panel}`} data-i18n-ignore aria-label={t('メニュー同期センター')}>
    {data?.osReadReview&&<details className={styles.run}>
      <summary>{label('Uber と OS の差分（読み取りのみ）','Uber 与 OS 差异（只读）','Uber 與 OS 差異（唯讀）')} · {dateLabel(data.osReadReview.capturedAt)}</summary>
      <p>{label('この一覧では名称・在庫・価格を変更せず、商品を公開しません。','此列表不改名称、库存或价格，也不发布商品。','此列表不改名稱、庫存或價格，也不發佈商品。')}</p>
      <h4>{label('名称確認','改名待核对','改名待核對')} ({data.osReadReview.renameCount})</h4>
      <ul>{data.osReadReview.renames.map(row=><li key={row.osId}>{row.oldName} → {row.newName}</li>)}</ul>
      <h4>{label('新規商品：未公開の候補','新商品：未发布的草稿候选','新商品：未發佈的草稿候選')} ({data.osReadReview.newItemCount})</h4>
      <ul>{data.osReadReview.newItems.map(row=><li key={row.nativeId}>{row.name}</li>)}</ul>
      {!!data.osReadReview.blockedCount&&<p>{label('条件付きオプション要確認','需核对条件选项组','需核對條件選項群組')} ({data.osReadReview.blockedCount})</p>}
    </details>}
    <div className="menu-publish-preview-head">
      <div><strong>{t('メニュー同期センター')}</strong><span>{t('Uber → OS → Rocket Now・出前館')}</span></div>
      <button type="button" className="secondary-button compact-button" disabled={busy} onClick={()=>void refresh()}>{t('状態を更新')}</button>
    </div>
    {identity&&<p className={styles.meta} title={label('ブラウザIDはこのブラウザ内で保持します。ページIDは再読み込みで変わります。','浏览器编号保存在此浏览器中，页面编号每次刷新都会改变。','瀏覽器編號保存在此瀏覽器中，頁面編號每次重新整理都會改變。')}>{label('ブラウザ','浏览器','瀏覽器')}{!identity.persistent&&label('（一時）','（临时）','（暫時）')} {identity.browserLabel} · {label('ページ','页面','頁面')} {identity.pageLabel} · {identity.clientLabel}</p>}
    <p>{language==='ja'?'メニュー更新で既存商品の売切を解除することはありません。販売状態は Store で操作します。':language==='zh-Hant'?'更新菜單不會恢復現有缺貨商品的銷售。銷售狀態請在 Store 操作。':'更新菜单不会恢复现有缺货商品的销售。销售状态请在 Store 操作。'} <a href="/store/menu">{language==='ja'?'Store の販売状態へ':language==='zh-Hant'?'前往 Store 銷售狀態':'前往 Store 销售状态'}</a></p>
    {source&&<>
      {review&&<div className={styles.overview} data-tone="warning">
        <strong>{scopedMenuReview?label('店舗向けメニューの変更確認','门店菜单变更待确认','門市菜單變更待確認'):label('削除・関連解除の確認','删除或移出分组待确认','刪除或移出分組待確認')}</strong>
        <p>{storeOnlyRemoval?label(
          `反映先は${reviewStoreName}の Rocket Now・出前館に限ります。全店舗の POS・Web予約では、引き続き現在のブランド共通メニューを使用します。`,
          `此次变更仅同步到 ${reviewStoreName} 的 Rocket Now 和出前館。各门店的 POS 和网站预约继续使用现有品牌共享菜单。`,
          `此次變更僅同步到 ${reviewStoreName} 的 Rocket Now 和出前館。各門市的 POS 和網站預約繼續使用現有品牌共用菜單。`
        ):label('この変更はまだ反映していません。承認すると、共通メニューを参照する他店舗の POS・Web 予約や、連携先にも影響します。','该变更尚未应用。批准后可能影响使用品牌共享菜单的其他门店 POS、网站预约及外送平台。','該變更尚未套用。批准後可能影響使用品牌共用菜單的其他門市 POS、網站預約及外送平台。')}</p>
        {!scopedMenuReview&&<details><summary>{label('対象を確認','查看受影响的项目','查看受影響的項目')}（{review.targets.length}）</summary>
          <ul>{review.targets.map((target,index)=><li key={`${target.key}-${index}`}>{target.name}</li>)}</ul>
        </details>}
        {reviewCaptureFailed&&<p role="status">{label('Uber の再読み取りで変更を確認できませんでした。','重新读取 Uber 时未能核实变更。','重新讀取 Uber 時未能核實變更。')}</p>}
        {storePublication?.preflightFailed&&<p role="status">{label('両方の配信が書き込み前に停止しました。Uber を再確認してから再配信できます。','两平台均在写入前停止。重新核对 Uber 后可以再同步。','兩平台均在寫入前停止。重新核對 Uber 後可以再同步。')}</p>}
        {reviewApproved&&!reviewCaptureFailed?<p role={storeOnlyRemoval?'status':undefined}>{storeOnlyRemoval&&storePublication?.queuedAt
          ?label('Rocket Now・出前館への配信を予約しました。各連携先の反映結果は下に表示します。','已将 Rocket Now 和出前館的发布任务加入队列。请在下方查看各平台的同步结果。','已將 Rocket Now 和出前館的發佈工作加入佇列。請在下方查看各平台的同步結果。')
          :storeOnlyRemoval&&storePublication?.expectedCaptureId
          ?label('承認済み・Uber の再読み取りを予約しました。','已批准，已安排重新读取 Uber。','已批准，已安排重新讀取 Uber。')
          :label('承認済み・再読み取り待ち','已批准，等待读取核对','已批准，等候讀取核對')}</p>:
          <button type="button" className="secondary-button compact-button" disabled={busy||active||!source.enabled||storeOnlyRemovalUnavailable} onClick={()=>{
            const change=scopedMenuReview?label('今回のメニュー変更','本次菜单变更','這次菜單變更'):label('表示された削除・関連解除','列出的删除或移出分组','列出的刪除或移出分組');
            const confirmation=reviewCaptureFailed?label(
              `${reviewStoreName}の Rocket Now・出前館への反映に向けて、Uber の再読み取りを予約しますか？`,
              `确认重新读取 Uber，以核对要同步至 ${reviewStoreName} 的 Rocket Now 和出前館的变更？`,
              `確認重新讀取 Uber，以核對要同步至 ${reviewStoreName} 的 Rocket Now 和出前館的變更？`
            ):storeOnlyRemoval?label(
              `${change}を${reviewStoreName}の Rocket Now・出前館に反映しますか？`,
              `确认将${change}同步到 ${reviewStoreName} 的 Rocket Now 和出前館？`,
              `確認將${change}同步到 ${reviewStoreName} 的 Rocket Now 和出前館？`
            ):label('表示された対象の削除・関連解除を他店舗と連携先にも反映しますか？','确认允许这些删除或分组移除同步到其他门店和渠道？','確認允許這些刪除或分組移除同步到其他門市和渠道？');
            if(!window.confirm(confirmation))return;
            void submit(storeOnlyRemoval
              ?{action:'approve-removal-for-store',reviewToken:review.token,storeId:source.store_id}
              :{action:'approve-removal',reviewToken:review.token});
          }}>{reviewCaptureFailed?label('Uber の再読み取りを再予約','重新安排读取 Uber','重新安排讀取 Uber')
            :storeOnlyRemoval?label('この店舗への反映を承認','批准同步至本店','批准同步至本店')
            :label('他店舗・連携先への反映を承認','批准跨店同步移除','批准跨店同步移除')}</button>}
        {storeOnlyRemovalUnavailable&&(!reviewApproved||reviewCaptureFailed)&&<p>{label('この店舗の連携設定を確認してください。','请检查本店的渠道连接设置。','請檢查本店的平台串接設定。')}</p>}
      </div>}
      <div className={styles.overview} data-tone={problem?'warning':active?'working':'success'} role="status">
        <strong>{failed.length?label(`${failed.length} プラットフォームへの反映が未完了です`,`${failed.length} 个平台的菜单尚未同步完成`,`${failed.length} 個平台的菜單尚未同步完成`):problem?t(problem.title):active?t('メニュー同期を実行中です'):source.revision?t('最新の同期結果を確認できます'):t('まだ同期していません')}</strong>
        <p>{failed.length?label('Uber の読み取り成功と他社への反映成功は別です。下の各平台に原因と次の操作を表示しています。','Uber 读取成功不代表其他平台已同步。请看下方每个平台的失败原因和处理方式。','Uber 讀取成功不代表其他平台已同步。請看下方每個平台的失敗原因和處理方式。'):problem?t(problem.action):t('各プラットフォームの結果は下に表示します。成功済みの同期を再実行する必要はありません。')}</p>
        {failed.length>0&&<p>{t('対応が必要')}：{failed.map(job=>platformNames[job.platform]).join('・')}</p>}
      </div>
      <div className={styles.actions}>
        <button type="button" className="primary-button compact-button" disabled={busy||active||!source.enabled} onClick={()=>void submit({action:'scan'})}>{t('Uber の最新メニューを確認')}</button>
        <span>{t('毎日12:00（日本時間）に自動確認')} · {t('新規商品は非公開')} · {t('画像は同期しません')}</span>
      </div>
      <p className={styles.meta}>{t('次回確認')}：{source.enabled?dateLabel(data!.nextCheck):t('無効')} · {t('最終読み取り')}：{source.last_checked_at?dateLabel(source.last_checked_at):t('未実行')}</p>
      <ul className={styles.jobs} aria-live="polite">{['uber_eats','rocket_now','demae_can'].map(platform=>{
        const success=data?.successes.find(row=>row.platform===platform);
        if(platform==='demae_can'&&demaeManualOnly) {
          const previousJob=data?.jobHistory.find(row=>row.platform===platform);
          return <li key={platform} data-state={orderState}>
            <div className={styles.platformHead}><strong>{platformNames[platform]}</strong><span className={styles.badge}>{demaeAutoOrder
              ?label('並び順の自動同期','排序自动','排序自動'):label('手動確認','手动核对','手動核對')}</span></div>
            {demaeOrderingInformation}
            {data?.demaeVpsAvailable&&<BridgeExecutionSwitch storeId={source.store_id} platform={platform} onExecutionChanged={()=>void refresh()}/>}
            <a href={platformUrls[platform]} target="_blank" rel="noreferrer">{t('管理画面を開く')} ↗</a>
            {(previousJob||success)&&<details>
              <summary>{label('過去の自動配信記録','历史自动同步记录','歷史自動同步紀錄')}</summary>
              {previousJob&&<small>{jobLabel(previousJob)} · {previousJob.revision&&<>{t('取込版')} {previousJob.revision} · </>}{dateLabel(previousJob.updated_at)}</small>}
              {previousJob?.last_error&&<code>{previousJob.last_error}</code>}
              {success&&previousJob?.status!=='succeeded'&&<small>{t('最終成功')}：{success.revision&&<>{t('取込版')} {success.revision} · </>}{dateLabel(success.completed_at)}</small>}
            </details>}
          </li>;
        }
        const job=data?.jobs.find(row=>row.platform===platform);
        const issue=menuSyncIssue(job?.last_error,language,{issues:job?.issues});
        const fullDemae=platform==='demae_can'&&data?.demaeVpsFull===true;
        const device=data?.devices.filter(row=>fullDemae?row.platform==='desktop_vps':row.platform===platform||row.platform==='desktop').sort((a,b)=>Date.parse(b.last_seen_at??'')-Date.parse(a.last_seen_at??''))[0];
        const offline=!device?.last_seen_at||Date.now()-Date.parse(device.last_seen_at)>120000;
        return <li key={platform} data-state={job?.status}><div className={styles.platformHead}><strong>{platformNames[platform]}</strong><span className={styles.badge}>{job?jobLabel(job):t('未実行')}</span></div>
          {job&&<><small>{job.revision&&<>{t('取込版')} {job.revision} · </>}{dateLabel(job.updated_at)}</small>
            {job.status==='processing'&&<ol className={styles.steps}>{['接続確認','差分確認','書き込み','回読確認'].map((step,index)=><li key={step} data-current={index===(['locating','capturing'].includes(job.phase??'')?0:job.phase==='preflight'?1:job.phase==='verifying'?3:2)}>{t(step)}</li>)}</ol>}
            {job.status==='processing'&&<MenuJobProgress progress={job.progress} updatedAt={job.updated_at} language={language}/>}
            {Boolean(job.heldTargets?.length)&&<details><summary>{label('確認が必要な商品','查看待核对项目','查看待核對項目')}</summary>
              <ul>{job.heldTargets?.map(held=><li key={held.sourceKey+held.reason}>{held.name} · {held.reason.startsWith('public_delivery_')
                ?label('公開配達価格を確認できません','公开配送价待核实','公開外送價待核實')
                :label('商品や所属の対応を確認してください','请核对商户商品及所属','請核對商戶商品及所屬')}</li>)}</ul>
            </details>}
            {job.status==='pending'&&job.attempts>0&&<small>{t('次の再試行')}：{dateLabel(job.available_at)} · {job.attempts} / 3</small>}
            {issue&&<><div className={styles.failure}><strong>{job.status==='pending'?label('現在の状況','当前情况','目前情況'):label('失敗理由','失败原因','失敗原因')}</strong><p>{t(issue.title)}</p><strong>{label('次の対応','下一步','下一步')}</strong><p>{t(issue.action)}</p></div><details><summary>{label('技術情報（調査用）','技术信息（排查用）','技術資訊（排查用）')}</summary><code>{job.last_error}</code></details></>}
            {(job.scopedRetry==='demae_login_cooldown'||job.scopedRetry==='demae_price_hold')&&<>
              <small>{job.scopedRetry==='demae_price_hold'
                ?label('前回は書き込み許可が発行されませんでした。価格と差分を再確認します。','上一次未发放写入许可。本次会重新核对价格和差异。','上一次未發放寫入許可。本次會重新核對價格和差異。')
                :label('出前館のログイン制限が解除されてから再試行してください。','等出前館的登录冷却结束后再重试。','等出前館的登入冷卻結束後再重試。')}</small>
              <button type="button" className="secondary-button compact-button" disabled={busy||active||!source.enabled}
                onClick={()=>void submit({action:'retry-demae-vps',jobId:job.id,storeId:source.store_id})}>
                {label('東京 VPS で再試行','由东京 VPS 重试','由東京 VPS 重試')}
              </button>
            </>}
            {job.scopedRetry==='rocket_group_timeout'&&<>
              <small>{label('現在の設定を読み取ってから、差分を反映します。','重新读取平台现状后继续处理差异。','重新讀取平台現況後繼續處理差異。')}</small>
              <button type="button" className="secondary-button compact-button" disabled={busy||active||!source.enabled}
                onClick={()=>void submit({action:'retry-rocket-vps',jobId:job.id,storeId:source.store_id})}>
                {label('差分を再確認して続行','重新核对差异并继续','重新核對差異並繼續')}
              </button>
            </>}
            {job.status==='failed'&&platform!=='uber_eats'&&!fullDemae&&<MenuSyncRecovery key={`${brandId}:${job.id}`} brandId={brandId} jobId={job.id} language={language}/>}
            {job.status==='failed'&&platform!=='uber_eats'&&!job.scopedRetry&&issue?.retry!==false&&<details><summary>{label('接続確認後の再試行','连接检查后重试','連線檢查後重試')}</summary>{retryButton(job)}</details>}
          </>}
          <small>{t('最終成功')}：{success?`${success.revision?`${t('取込版')} ${success.revision} · `:''}${dateLabel(success.completed_at)}`:t('未実行')}</small>
          {offline&&<small>{t('Bridge の接続を確認してください')} · {device?.last_seen_at?dateLabel(device.last_seen_at):t('接続記録なし')}</small>}
          {!fullDemae&&<PlatformConnectionRecovery key={`${source.store_id}:${platform}`} storeId={source.store_id} platform={platform}/>}
          <a href={platformUrls[platform]} target="_blank" rel="noreferrer">{t('管理画面を開く')} ↗</a>
          {(platform==='rocket_now'||platform==='uber_eats'||(platform==='demae_can'&&data?.demaeVpsAvailable))
            &&<BridgeExecutionSwitch storeId={source.store_id} platform={platform} onExecutionChanged={()=>void refresh()}/>}
          {fullDemae&&demaeAutoOrder&&<details open={orderWorking||orderFailed}><summary>{label('並び順の確認','排序核对','排序核對')}</summary>{demaeOrderingInformation}</details>}
          {platform==='demae_can'&&!fullDemae&&<small>{t('普通のブラウザと Bridge のログインは別です。Bridge の専用画面を確認してください。')}</small>}
        </li>;
      })}</ul>
      <div className={styles.history}><strong>{t('同期履歴')}</strong>
        {data?.runs.length?data.runs.slice(0,showAll?20:5).map(run=>{
          const scopedCaptureId=run.summary.storePublication?.captureCommandId;
          const jobs=data.jobHistory.filter(job=>scopedCaptureId?job.storePublicationCaptureId===scopedCaptureId:!job.storePublicationCaptureId&&job.revision===String(run.revision));
          return <details key={run.id} className={styles.run}><summary><span>{dateLabel(run.created_at)} · {t('取込版')} {run.revision} · {t(run.trigger==='manual'?'手動':run.trigger==='scheduled'?'自動':'過去の記録')}</span><small>{scopedCaptureId?label('この店舗の Rocket Now・出前館への配信を予約','已安排向本店的 Rocket Now 和出前館发布','已安排向本店的 Rocket Now 和出前館發佈'):run.summary.noChanges?(run.summary.reconciliation?.queued?label('Uber は変更なし・各社の確認を予約','Uber 无变化·已安排平台核对','Uber 無變化·已安排平台核對'):run.summary.demaeMenuOrder==='eligible'||run.summary.demaeOrderPlan?.length ? noChangeOrderLabel : t('確認済み・変更なし（配信なし）')):`${t('新規')} ${run.summary.added} · ${t('名称変更')} ${run.summary.renamed??'—'} · ${t('価格変更')} ${run.summary.repriced??'—'} · ${t('移動')} ${run.summary.moved??'—'} · ${t('削除')} ${run.summary.archived}`}</small></summary>
          {(scopedCaptureId||!run.summary.noChanges||Boolean(run.summary.reconciliation?.queued))&&jobs.length>0&&<div className={styles.runJobs}>{jobs.map(job=>{
            const issue=menuSyncIssue(job.last_error,language,{issues:job.issues});
            return <div key={job.id}><span>{platformNames[job.platform]}：{jobLabel(job)}</span>{issue&&<p>{t(issue.title)} · {t(issue.action)}</p>}{job.retries?.map((retry,index)=><small key={`${retry.at}-${index}`}>{dateLabel(retry.at)} · {t('手動再試行')} · {t(menuSyncIssue(retry.error,language)?.title??'同期を完了できませんでした')}</small>)}{job.status==='failed'&&data.jobs.some(row=>row.id===job.id)&&issue?.retry!==false&&retryButton(job)}</div>;
          })}</div>}
          {run.summary.pendingRemoval>0&&<p>{scopedCaptureId?label('承認した削除・関連解除','已批准删除或移出分组','已批准刪除或移出分組'):t('削除候補（再確認待ち）')}：{run.summary.pendingRemoval}</p>}
          {meaningfulMenuChanges(run.summary.changes).length?<div className={styles.changes}>{meaningfulMenuChanges(run.summary.changes).map((change,index)=><div key={`${change.sourceKey}-${index}`}><strong>{change.name}</strong><span>{t(change.field)}</span><p><span>{label('変更前','修改前','修改前')}：{menuChangeValue(change,change.before,language)}</span><br/><span>{label('変更後','修改后','修改後')}：{menuChangeValue(change,change.after,language)}</span></p>{change.field==='数量ルール'&&<details><summary>{label('詳細ルール（技術情報）','完整规则（技术信息）','完整規則（技術資訊）')}</summary><code>{change.before} → {change.after}</code></details>}{change.kind==='added'&&<small>{t('新規商品は非公開')}</small>}</div>)}</div>:<p>{run.summary.changes?.length?label('設定値は同じです。データ内の項目順だけの違いは変更として表示しません。','设置值没有变化，已隐藏仅字段排列顺序不同的记录。','設定值沒有變化，已隱藏僅欄位排列順序不同的記錄。'):t(run.summary.noChanges?'メニューに変更はありません。':'この履歴には詳細な差分が保存されていません。')}</p>}
          {run.summary.noChanges&&!scopedCaptureId&&<p className={styles.meta}>{run.summary.reconciliation?.queued?label('Uber の原本は変わっていません。各社の現在のメニューと並び順を再確認し、差分だけ修正します。完了結果は各社の状態で確認してください。','Uber 原本没有变化。已安排重新核对各平台当前菜单和顺序，只修正差异；是否完成请以上方平台结果为准。','Uber 原本沒有變化。已安排重新核對各平台目前菜單及順序，只修正差異；是否完成請以上方平台結果為準。'):label('今回の確認では再配信していません。過去の配信失敗が解消したことを意味しません。','这次检查未重新发布菜单，不代表之前的同步失败已解决。','這次檢查未重新發佈菜單，不代表之前的同步失敗已解決。')}</p>}
          {run.summary.reconciliation?.blocked.map((block,index)=>{const issue=menuSyncIssue(block.code,language);return issue?<p className={styles.meta} key={`${block.platform??''}-${index}`}>{block.platform?`${platformNames[block.platform]??''}：`:''}{issue.title} · {issue.action}</p>:null;})}
          </details>;
        }):<p>{t('未実行')}</p>}
        {(data?.runs.length??0)>5&&<button type="button" className="secondary-button compact-button" onClick={()=>setShowAll(!showAll)}>{t(showAll?'最近5件に戻す':'過去の履歴を表示')}</button>}
      </div>
      <details><summary>{t('同期設定')}</summary><div className={styles.settings}>
        <p>{t(source.enabled?'Uber 原本の読み取り：有効':'Uber 原本の読み取り：未有効化')}
          {!storeOnlyRemoval&&<> / {demaeManualOnly&&source.auto_publish?label('自動配信：Rocket Now','自动同步：Rocket Now','自動同步：Rocket Now'):t(source.auto_publish?'他社への自動配信：有効':'他社への自動配信：未有効化')}</>}
        </p>
        <p>{storeOnlyRemoval?label('Uber から読み取ったメニューの変更は、承認後にこの店舗の Rocket Now・出前館へ配信します。','从 Uber 读取到的菜单变更在批准后发布到本店的 Rocket Now 和出前館。','從 Uber 讀取到的菜單變更在批准後發佈到本店的 Rocket Now 和出前館。'):label('価格は Uber と統一します。OS・Web予約・POS・Rocket Now・出前館も同じ価格です。価格変更は Uber で行ってください。','价格统一跟随 Uber，OS、网站预约、POS、火箭和出前馆使用相同价格。请在 Uber 修改价格。','價格統一跟隨 Uber，OS、網站預約、POS、火箭和出前館使用相同價格。請在 Uber 修改價格。')}</p><p>{t('新規商品は非公開')}</p>
        <p>{t('画像は読み取りのみです。画像の登録・変更・削除は各配達サービスの管理画面で行ってください。')}</p>
      </div></details>
    </>}
    {notice&&<p role="status">{t(notice)}</p>}
    {error&&<p role="alert">{t(error)}</p>}
  </section>;
}
