// ==UserScript==
// @name         JS-trufflehog
// @namespace    https://abirasecurity.com
// @version      3.2.0
// @description  TruffleHog-grade secret detection via SharePoint/OneDrive Search API. Scope: all SharePoint Online and OneDrive TLDs (commercial, GCC/GCC High/DoD, China). Phase 3 downloads archives to disk for local scanning (no more JSZip timeouts).
// @author       Abira Security
// @match        https://*.sharepoint.com/*
// @match        https://*-my.sharepoint.com/*
// @match        https://*.sharepoint.de/*
// @match        https://*-my.sharepoint.de/*
// @match        https://*.sharepoint.us/*
// @match        https://*-my.sharepoint.us/*
// @match        https://*.sharepoint-mil.us/*
// @match        https://*-my.sharepoint-mil.us/*
// @match        https://*.sharepoint.cn/*
// @match        https://*-my.sharepoint.cn/*
// @match        https://onedrive.live.com/*
// @match        https://*.onedrive.live.com/*
// @match        https://*.onedrive.com/*
// @grant        GM_xmlhttpRequest
// @grant        GM_setValue
// @grant        GM_getValue
// @grant        GM_deleteValue
// @grant        GM_notification
// @grant        GM_registerMenuCommand
// @grant        GM_addStyle
// @grant        unsafeWindow
// @connect      sharepoint.com
// @connect      sharepoint.de
// @connect      sharepoint.us
// @connect      sharepoint-mil.us
// @connect      sharepoint.cn
// @connect      onedrive.live.com
// @connect      onedrive.com
// @run-at       document-idle
// @noframes
// ==/UserScript==

/*
================================================================
HOW IT WORKS
================================================================
JS-trufflehog is a Tampermonkey/Greasemonkey userscript that runs
INSIDE an authenticated browser session on a SharePoint Online or
OneDrive site. It uses the logged-in user's own session cookie (no
credentials are extracted or stored) to call the native SharePoint
Search REST API (`/_api/search/query`) and crawl every document the
current account can see.

Three phases, resumable via GM_setValue/GM_getValue state:

  Phase 1 — SEARCH
    Builds a term list from all 53 built-in secret-detector keyword
    lists (AWS keys, Azure, GCP, GitHub/GitLab/Bitbucket tokens,
    Slack/Teams webhooks, DB connection strings, private keys, JWTs,
    generic password/secret/token patterns, etc.) and fires parallel
    SharePoint Search API queries for each term. Every hit's title
    and highlighted snippet is run through the same regex+entropy
    detector engine as TruffleHog (Shannon entropy threshold per
    detector type, keyword pre-filter to cut false positives, and a
    false-positive denylist for git SHAs, repeated chars, GUIDs, and
    placeholder values like "example"/"dummy"/"test").

  Phase 2 — FIND ARCHIVES
    Separately queries the Search API by file extension (zip, 7z,
    rar, gz, tar, xlsx, xls, xlsm, ods, docx, docm, odt, vsdx — pptx/
    pptm/odp are skipped by default) to build a list of container
    files whose CONTENTS were not already full-text indexed/searched
    in Phase 1.

  Phase 3 — DOWNLOAD
    Downloads each archive found in Phase 2 (via GM_xmlhttpRequest,
    which bypasses the page's CORS restrictions) directly to the
    browser's Downloads folder, skipping anything over
    CONFIG.maxDownloadSizeMB (default 50MB). It does NOT unzip or
    scan archive contents in-browser — that step is intentionally
    left to a companion local scanner (e.g. real TruffleHog, or a
    local script) run against the downloaded files, since in-browser
    JS zip extraction was unreliable/slow on large archives (the
    reason v3.2 replaced the old JSZip-based in-browser extraction).

Throughout all three phases, a floating on-page panel (bottom-right)
shows live progress, elapsed time, hit/download counts, top
detector matches, and recent errors. State is checkpointed to
Tampermonkey storage every 5 search batches / 20 downloads so a
closed tab or crashed browser can resume mid-scan instead of
restarting.

At the end of the run, all Phase 1 search-hit results (title, path,
snippet, matched detector, severity, entropy) are bundled into one
JSON file and auto-downloaded as `sp-scan-YYYY-MM-DD.json`. Large
runs also auto-save intermediate batches every 5,000 results so
nothing is lost if the browser is closed before the pipeline
finishes.

================================================================
HOW TO USE IT
================================================================
1. Install Tampermonkey (or Greasemonkey/Violentmonkey) in the
   browser you'll use for the engagement.

2. Install this script: Tampermonkey dashboard → "Create a new
   script" → paste the full contents of this file → save. The
   @match/@connect lines above scope it to SharePoint Online (all
   geos: commercial .com, GCC .us, GCC High/DoD sharepoint-mil.us,
   Germany .de, China .cn — including each region's "-my" OneDrive
   personal-site domain) and the standalone OneDrive consumer domain
   (onedrive.live.com / onedrive.com).

3. Log in normally to the target SharePoint/OneDrive tenant with the
   account you are authorized to test (this script scans whatever
   that account can already see — it does not escalate privileges
   or bypass auth).

4. Navigate to any page under the target site
   (https://<tenant>.sharepoint.com/... or the tenant's OneDrive).
   The floating "JS-trufflehog" panel appears bottom-right.

5. Click "▶ Start" (or use the Tampermonkey menu command
   "🔍 Start Fresh Scan"). The scan runs through Phase 1 → 2 → 3
   automatically. You can also trigger it manually from the browser
   console: `spScan.freshScan()`.

6. If the browser is closed or the tab reloads mid-scan, reopen the
   target site and click "⏩ Resume" (or the Tampermonkey menu
   command "▶️ Resume Scan") to pick up where it left off. Scanner
   state is namespaced to the `sp-scanner-v32` key in Tampermonkey
   storage and is NOT cleared automatically until a scan completes
   or you run "🧹 Clear State".

7. Downloaded archive files land in the browser's normal Downloads
   folder. Scan those locally with a real secret scanner (TruffleHog,
   gitleaks, or equivalent) — this script's in-browser detectors only
   cover text already returned by the SharePoint Search API in Phase 1
   (document titles/snippets), not archive contents.

8. The final JSON results file (`sp-scan-<date>.json`) contains one
   row per search hit with Title, Path, Snippet, Extension, Author,
   Modified date, and — when a detector matched — a `DetectorHits`
   array (detector name, severity, matched string, entropy score).
   Review every `critical`/`high` severity hit manually before
   treating it as a confirmed secret; the entropy+keyword heuristics
   reduce false positives but do not eliminate them.

9. Use "💾 Download Results" at any time during a run to save a
   snapshot of everything found so far without stopping the scan.

AUTHORIZATION: Only run this script against a SharePoint/OneDrive
tenant you are explicitly authorized to test, using an account
provided for that engagement. It operates entirely within that
account's own read permissions — it does not attempt privilege
escalation, credential theft, or access to content the logged-in
user cannot already see.
================================================================
*/

/* jshint esversion: 8 */
(function() {
'use strict';

const CONFIG = {
    parallelSearches: 4,
    parallelDownloads: 4,
    maxResultsPerTerm: 1000,
    spPageSize: 500,
    maxDownloadSizeMB: 50,
    retryDelayMs: 2000,
    maxRetries: 3,
    batchSaveEvery: 5000,
    downloadTimeoutMs: 120000,
    minIdEntropy: 3.0,
    minSecretEntropy: 4.25,
    archiveLimits: {
        zip:500, "7z":500, rar:500, gz:500, tar:500,
        xlsx:500, xls:500, xlsm:500, ods:500,
        docx:200, docm:200, odt:200,
        pptx:0, pptm:0, odp:0,
        vsdx:100,
    },
};

// ================================================================
// SEMAPHORE
// ================================================================
class Semaphore {
    constructor(max){this.max=max;this.active=0;this.queue=[];}
    acquire(){return new Promise(r=>{if(this.active<this.max){this.active++;r();}else this.queue.push(r);});}
    release(){this.active--;if(this.queue.length>0){this.active++;this.queue.shift()();}}
    async run(fn){await this.acquire();try{return await fn();}finally{this.release();}}
}
const searchSem=new Semaphore(CONFIG.parallelSearches);
const dlSem=new Semaphore(CONFIG.parallelDownloads);

// ================================================================
// ENTROPY + DETECTORS (same 53 from v3.1)
// ================================================================
function shannonEntropy(s){if(!s||s.length===0)return 0;const f={};for(let i=0;i<s.length;i++)f[s[i]]=(f[s[i]]||0)+1;let e=0;const l=s.length;for(const c in f){const p=f[c]/l;if(p>0)e-=p*Math.log2(p);}return e;}

const DETECTORS=[{name:"AWS Access Key ID",patterns:[/\b((?:AKIA|ABIA|ACCA|ASIA)[A-Z0-9]{16})\b/g],keywords:["akia","abia","acca","asia"],entropy:3,severity:"critical"},{name:"AWS Secret Access Key",patterns:[/(?:[^A-Za-z0-9+\/]|^)([A-Za-z0-9+\/]{40})(?:[^A-Za-z0-9+\/]|$)/gm],keywords:["aws_secret","secret_access_key","aws_secret_access_key","secretaccesskey","secret_key"],entropy:4.25,severity:"critical"},{name:"AWS Session Token",patterns:[/\b(FwoGZXIvYXdzE[A-Za-z0-9+\/=]{100,800})\b/g],keywords:["fwogzxivyxdze","aws_session_token"],entropy:4,severity:"critical"},{name:"Azure Storage Key",patterns:[/\b([A-Za-z0-9+\/]{86}==)\b/g],keywords:["accountkey","azure","defaultendpointsprotocol"],entropy:4,severity:"critical"},{name:"Azure Connection String",patterns:[/DefaultEndpointsProtocol=https?;AccountName=[^;]+;AccountKey=([A-Za-z0-9+\/]{86}==)/gi],keywords:["defaultendpointsprotocol","accountkey"],entropy:0,severity:"critical"},{name:"Azure App Config",patterns:[/Endpoint=(https:\/\/[a-zA-Z0-9-]+\.azconfig\.io);Id=([a-zA-Z0-9+\/=]+);Secret=([a-zA-Z0-9+\/=]+)/gi],keywords:["azconfig.io"],entropy:0,severity:"critical"},{name:"Azure Client Secret",patterns:[/\b([a-zA-Z0-9~_.-]{34,40})\b/g],keywords:["client_secret","clientsecret","azure_client_secret"],entropy:4,severity:"high"},{name:"GCP API Key",patterns:[/\bAIza[0-9A-Za-z_-]{35}\b/g],keywords:["aiza"],entropy:3,severity:"high"},{name:"GCP Service Account JSON",patterns:[/"type"\s*:\s*"service_account"[\s\S]{0,500}"private_key"\s*:\s*"-----BEGIN[^"]+"/g],keywords:["service_account","private_key_id"],entropy:0,severity:"critical"},{name:"GitHub Token (Classic PAT)",patterns:[/\b(ghp_[a-zA-Z0-9]{36})\b/g],keywords:["ghp_"],entropy:3,severity:"critical"},{name:"GitHub Token (Fine-grained)",patterns:[/\b(github_pat_[a-zA-Z0-9_]{82})\b/g],keywords:["github_pat_"],entropy:3,severity:"critical"},{name:"GitHub Token (OAuth/App/Actions)",patterns:[/\b(gh[ors]_[a-zA-Z0-9]{36,255})\b/g],keywords:["gho_","ghr_","ghs_"],entropy:3,severity:"critical"},{name:"GitLab Token",patterns:[/\b(glpat-[a-zA-Z0-9_-]{20,})\b/g,/\b(gldt-[a-zA-Z0-9_-]{20,})\b/g,/\b(glrt-[a-zA-Z0-9_-]{20,})\b/g],keywords:["glpat-","gldt-","glrt-"],entropy:3,severity:"critical"},{name:"Bitbucket Token",patterns:[/\b(ATCTT3xFfG[A-Za-z0-9+\/=_-]+=[A-Za-z0-9]{8})\b/g,/\b(BBDC-[A-Za-z0-9+\/@_-]{40,50})\b/g],keywords:["atctt3","bbdc-"],entropy:3,severity:"high"},{name:"Slack Token",patterns:[/\b(xox[bpa]-[0-9]{10,13}-[0-9]{10,13}[a-zA-Z0-9-]*)\b/g],keywords:["xoxb-","xoxp-","xoxa-"],entropy:0,severity:"critical"},{name:"Slack Webhook",patterns:[/https:\/\/hooks\.slack\.com\/services\/T[a-zA-Z0-9_]+\/B[a-zA-Z0-9_]+\/[a-zA-Z0-9_]+/g],keywords:["hooks.slack.com"],entropy:0,severity:"high"},{name:"Teams Webhook",patterns:[/https:\/\/[a-zA-Z0-9-]+\.webhook\.office\.com\/webhookb2\/[a-zA-Z0-9-]{36}@[a-zA-Z0-9-]{36}\/IncomingWebhook\/[a-zA-Z0-9]{32}\/[a-zA-Z0-9-]{36}/g],keywords:["webhook.office.com"],entropy:0,severity:"high"},{name:"Stripe Secret Key",patterns:[/\b([rs]k_live_[a-zA-Z0-9]{20,247})\b/g],keywords:["sk_live_","rk_live_"],entropy:3,severity:"critical"},{name:"Fortis Payment Creds",patterns:[/user_api_key\s*[:=]\s*["']?([^\s"',;]{8,80})/gi,/developer[-_]id\s*[:=]\s*["']?([^\s"',;]{4,50})/gi,/\b(466\d{9})\b/g],keywords:["fortis","user_api_key","developer-id","developer_id","simplepay","fortispay"],entropy:0,severity:"critical"},{name:"SendGrid API Key",patterns:[/\b(SG\.[a-zA-Z0-9_-]{20,24}\.[a-zA-Z0-9_-]{39,50})\b/g],keywords:["sg."],entropy:3,severity:"high"},{name:"OpenAI API Key",patterns:[/\b(sk-(?:(?:proj|svcacct)-)?[a-zA-Z0-9]{20,}T3BlbkFJ[A-Za-z0-9_-]+)\b/g,/\b(sk-[a-zA-Z0-9]{48})\b/g],keywords:["sk-","t3blbkfj","openai"],entropy:4,severity:"critical"},{name:"Anthropic API Key",patterns:[/\b(sk-ant-(?:admin01|api03)-[a-zA-Z0-9_-]{93}AA)\b/g],keywords:["sk-ant-"],entropy:4,severity:"critical"},{name:"MongoDB URI",patterns:[/\b(mongodb(?:\+srv)?:\/\/[^\s"'<>,{}]{10,500})\b/g],keywords:["mongodb://","mongodb+srv://"],entropy:0,severity:"critical"},{name:"PostgreSQL URI",patterns:[/\b(postgres(?:ql)?:\/\/[^\s"'<>,{}]{10,500})\b/g],keywords:["postgres://","postgresql://"],entropy:0,severity:"critical"},{name:"MySQL URI",patterns:[/\b(mysql:\/\/[^\s"'<>,{}]{10,500})\b/g],keywords:["mysql://"],entropy:0,severity:"critical"},{name:"JDBC Connection String",patterns:[/(jdbc:[a-z]{3,10}:[^\s"'<>,{}]{10,511})/gi],keywords:["jdbc:"],entropy:0,severity:"high"},{name:"SQL Server Connection String",patterns:[/((?:Server|Data Source)\s*=\s*[^;]+;[^;]*(?:Password|Pwd)\s*=\s*[^;]+)/gi],keywords:["data source","server=","password=","pwd="],entropy:0,severity:"critical"},{name:"Snowflake Account",patterns:[/\b([a-zA-Z]{7}-[0-9a-zA-Z_-]{1,255}(?:\.privatelink)?\.snowflakecomputing\.com)\b/g],keywords:["snowflake","snowflakecomputing"],entropy:0,severity:"high"},{name:"Redis URI",patterns:[/\b(rediss?:\/\/[^\s"'<>,{}]{10,500})\b/g],keywords:["redis://","rediss://"],entropy:0,severity:"high"},{name:"Private Key",patterns:[/(-----\s*BEGIN\s+(?:RSA |EC |DSA |OPENSSH )?PRIVATE KEY\s*-----[\s\S]{20,5000}?-----\s*END\s+(?:RSA |EC |DSA |OPENSSH )?PRIVATE KEY\s*-----)/gi],keywords:["begin","private key"],entropy:0,severity:"critical"},{name:"JWT Token",patterns:[/\b(eyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,})\b/g],keywords:["eyj"],entropy:0,severity:"high"},{name:"Bearer Token",patterns:[/(?:bearer|authorization)\s*[:=]\s*["']?\s*(?:Bearer\s+)?([a-zA-Z0-9_-]{20,500})/gi],keywords:["bearer","authorization"],entropy:3.5,severity:"high"},{name:"Okta API Token",patterns:[/\b(00[a-zA-Z0-9_-]{40})\b/g],keywords:["okta","ssws"],entropy:3.5,severity:"critical"},{name:"Salesforce Token",patterns:[/\b(00[a-zA-Z0-9]{13}![a-zA-Z0-9_.]{96})\b/g],keywords:["00d","salesforce","force.com"],entropy:3,severity:"critical"},{name:"Databricks Token",patterns:[/\b(dapi[0-9a-f]{32}(?:-\d)?)\b/g],keywords:["dapi"],entropy:3,severity:"high"},{name:"NPM Token",patterns:[/\b(npm_[a-zA-Z0-9]{36})\b/g],keywords:["npm_"],entropy:3,severity:"high"},{name:"Docker Hub Token",patterns:[/\b(dckr_pat_[a-zA-Z0-9_-]{27})\b/g],keywords:["dckr_pat_"],entropy:3,severity:"high"},{name:"Confluent Kafka",patterns:[/\b([A-Z0-9]{16})\b/g],keywords:["confluent","kafka","schema.registry","bootstrap.servers","sasl.jaas.config"],entropy:3.5,severity:"critical"},{name:"Kafka SASL JAAS",patterns:[/(org\.apache\.kafka\.common\.security\.plain\.PlainLoginModule\s+required[^;]{10,500};)/g],keywords:["plainloginmodule","sasl.jaas"],entropy:0,severity:"critical"},{name:"Credentials in URL",patterns:[/\b(https?:\/\/[^\s:@]{1,50}:([^\s:@"'<>]{3,80})@[a-zA-Z0-9.-]+[^\s"'<>]*)\b/g],keywords:["://","@"],entropy:0,severity:"high"},{name:"Generic Password",patterns:[/(?:password|passwd|pwd|pass)\s*[:=]\s*["']?([^\s"',;]{4,80})/gi],keywords:["password","passwd","pwd"],entropy:2.5,severity:"medium"},{name:"Generic API Key",patterns:[/(?:api[_-]?key|apikey|api[_-]?secret)\s*[:=]\s*["']?([^\s"',;]{8,80})/gi],keywords:["api_key","apikey","api-key","api_secret"],entropy:3,severity:"medium"},{name:"Generic Secret",patterns:[/(?:client[_-]?secret|secret[_-]?key|secret_token|app_secret)\s*[:=]\s*["']?([^\s"',;]{8,80})/gi],keywords:["client_secret","secret_key","secret_token","app_secret"],entropy:3,severity:"medium"},{name:"Generic Token",patterns:[/(?:access[_-]?token|auth[_-]?token|refresh[_-]?token)\s*[:=]\s*["']?([^\s"',;]{8,200})/gi],keywords:["access_token","auth_token","refresh_token"],entropy:3,severity:"medium"},{name:"Mailinator Address",patterns:[/([a-zA-Z0-9._%+-]+@mailinator\.com)/gi],keywords:["mailinator"],entropy:0,severity:"info"},{name:"Internal Hostname",patterns:[/\b([a-zA-Z0-9_-]+\.(?:int|internal|corp|local|dit|dev|staging)\.[a-zA-Z0-9._-]+)\b/g],keywords:[".int.",".internal.",".corp.",".local.",".dit."],entropy:0,severity:"info"}];

const FP_PATS=[/^[0-9a-f]{40}$/i,/^(.)\1{7,}$/,/^0{8,}$/,/^[A-F0-9]{8}-[A-F0-9]{4}-/i,/^test|example|sample|dummy|fake|placeholder/i];
function isFP(m){for(const fp of FP_PATS)if(fp.test(m))return true;return false;}

function runDetectors(text,src){
    const hits=[];if(!text||!text.length)return hits;const tl=text.toLowerCase();
    for(const det of DETECTORS){
        let hk=false;for(const kw of det.keywords)if(tl.indexOf(kw)!==-1){hk=true;break;}
        if(!hk)continue;
        for(const pat of det.patterns){pat.lastIndex=0;let m,mc=0;
            while((m=pat.exec(text))!==null&&mc<10){const c=m[1]||m[0];
                if(det.entropy>0&&shannonEntropy(c)<det.entropy)continue;if(isFP(c))continue;
                const cs=Math.max(0,m.index-100),ce=Math.min(text.length,m.index+m[0].length+100);
                hits.push({Detector:det.name,Severity:det.severity,Match:c.substring(0,200),
                    Context:text.substring(cs,ce).substring(0,300),Source:src,
                    Entropy:Math.round(shannonEntropy(c)*100)/100});mc++;}}
    }return hits;
}

// ================================================================
// STATE
// ================================================================
let STATE={phase:"init",running:false,searchTermIndex:0,searchResults:[],searchTermsDone:0,searchTermsTotal:0,
    archiveFiles:[],archiveResults:[],archivesDone:0,downloadsDone:0,downloadsOk:0,downloadsFailed:0,downloadsSkipped:0,
    errors:[],recentErrors:[],stats:{searchHits:0,archivesFound:0,detectorHits:{},activeDownloads:0},
    startTime:Date.now(),lastSave:0,currentFile:""};

function saveState(){try{STATE.lastSave=Date.now();GM_setValue("sp-scanner-v32",JSON.stringify({
    phase:STATE.phase,searchTermIndex:STATE.searchTermIndex,archiveFiles:STATE.archiveFiles,
    errors:STATE.errors.slice(0,50),stats:STATE.stats,startTime:STATE.startTime,lastSave:STATE.lastSave,
    resultCount:STATE.searchResults.length,searchTermsDone:STATE.searchTermsDone,searchTermsTotal:STATE.searchTermsTotal,
    archivesDone:STATE.archivesDone,downloadsDone:STATE.downloadsDone,downloadsOk:STATE.downloadsOk,
}));}catch(e){}}
function loadState(){try{const s=GM_getValue("sp-scanner-v32");return s?JSON.parse(s):null;}catch(e){return null;}}
function clearState(){GM_deleteValue("sp-scanner-v32");}
function elapsed(){const s=Math.floor((Date.now()-STATE.startTime)/1000);return`${Math.floor(s/60)}m${s%60}s`;}
function sleep(ms){return new Promise(r=>setTimeout(r,ms));}

function addError(msg){
    const err={time:new Date().toISOString().slice(11,19),msg};
    STATE.errors.push(err);STATE.recentErrors.unshift(err);
    if(STATE.recentErrors.length>50)STATE.recentErrors.length=50;
}

// ================================================================
// HTTP
// ================================================================
async function fetchRetry(url,opts,retries=CONFIG.maxRetries){
    for(let i=0;i<=retries;i++){
        try{const c=new AbortController();const t=setTimeout(()=>c.abort(),60000);
            const r=await fetch(url,{...opts,signal:c.signal});clearTimeout(t);
            if(r.status===429||r.status===503){await sleep(CONFIG.retryDelayMs*Math.pow(2,i));continue;}
            return r;
        }catch(e){if(e.name==='AbortError')return null;if(i<retries)await sleep(CONFIG.retryDelayMs*Math.pow(2,i));else throw e;}
    }
}

// GM download — bypasses CORS
function gmDownloadBlob(url){
    return new Promise(resolve=>{
        let done=false;
        const timer=setTimeout(()=>{if(!done){done=true;resolve(null);}},CONFIG.downloadTimeoutMs);
        try{
            GM_xmlhttpRequest({method:'GET',url,responseType:'blob',anonymous:false,timeout:CONFIG.downloadTimeoutMs-5000,
                onload(r){if(done)return;done=true;clearTimeout(timer);
                    if(r.status>=200&&r.status<300&&r.response&&r.response.size>0)resolve(r.response);
                    else resolve(null);},
                onerror(){if(!done){done=true;clearTimeout(timer);resolve(null);}},
                ontimeout(){if(!done){done=true;clearTimeout(timer);resolve(null);}},
            });
        }catch(e){if(!done){done=true;clearTimeout(timer);resolve(null);}}
    });
}

// ================================================================
// UI
// ================================================================
GM_addStyle(`
#sp-scanner-panel{position:fixed;bottom:12px;right:12px;width:420px;z-index:999999;
  font-family:'Segoe UI',system-ui,sans-serif;font-size:13px;color:#e8e8e8;
  background:#1a1a2e;border:1px solid #444;border-radius:10px;box-shadow:0 4px 24px rgba(0,0,0,.5)}
#sp-scanner-panel.collapsed .sp-body{display:none}
.sp-header{display:flex;justify-content:space-between;align-items:center;padding:10px 14px;background:#16213e;border-radius:10px 10px 0 0;cursor:pointer;user-select:none}
.sp-header h3{margin:0;font-size:14px;color:#0af}.sp-badge{background:#0af;color:#000;font-size:11px;padding:2px 8px;border-radius:8px;font-weight:700}
.sp-body{padding:10px 14px;max-height:500px;overflow-y:auto}
.sp-row{display:flex;justify-content:space-between;padding:3px 0;border-bottom:1px solid #222}
.sp-label{color:#888;min-width:130px}.sp-val{color:#fff;font-weight:600;text-align:right}
.sp-section{margin-top:8px;padding-top:6px;border-top:1px solid #333}
.sp-section h4{margin:0 0 4px;font-size:12px;color:#888;text-transform:uppercase;letter-spacing:.5px}
.sp-progress-bar{width:100%;height:6px;background:#222;border-radius:3px;margin:6px 0;overflow:hidden}
.sp-progress-fill{height:100%;border-radius:3px;transition:width .3s}
.sp-file-current{color:#666;font-size:11px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;max-width:390px}
.sp-error-item{padding:3px 0;border-bottom:1px solid #222;font-size:11px;color:#ff6666;word-break:break-all}
.sp-error-time{color:#666;margin-right:6px}
.sp-btn{padding:6px 14px;border:none;border-radius:6px;cursor:pointer;font-size:12px;font-weight:600;margin:4px 4px 4px 0}
.sp-btn-primary{background:#0af;color:#000}.sp-btn-danger{background:#c00;color:#fff}.sp-btn-ghost{background:#333;color:#ccc}
.sp-det-row{display:flex;justify-content:space-between;padding:2px 0;font-size:11px}
.sp-det-name{color:#aaa;max-width:240px;overflow:hidden;text-overflow:ellipsis}.sp-det-count{color:#fff;font-weight:600}
.sp-collapsed-stats{display:none;padding:6px 14px;font-size:12px}
#sp-scanner-panel.collapsed .sp-collapsed-stats{display:block}
#sp-scanner-panel.collapsed .sp-header{border-radius:10px}
`);

function createUI(){
    const p=document.createElement('div');p.id='sp-scanner-panel';
    p.innerHTML=`<div class="sp-header" id="sp-hdr"><h3>🔍 JS-trufflehog</h3><span class="sp-badge" id="sp-phase">READY</span></div>
    <div class="sp-collapsed-stats" id="sp-cstats"></div>
    <div class="sp-body" id="sp-body">
        <div class="sp-progress-bar"><div class="sp-progress-fill" id="sp-prog" style="width:0%;background:#0af"></div></div>
        <div class="sp-file-current" id="sp-cur">&nbsp;</div>
        <div class="sp-section">
            <div class="sp-row"><span class="sp-label">⏱ Elapsed</span><span class="sp-val" id="sp-time">0m0s</span></div>
            <div class="sp-row"><span class="sp-label">🔎 Search hits</span><span class="sp-val" id="sp-shits">0</span></div>
            <div class="sp-row"><span class="sp-label">📦 Archives found</span><span class="sp-val" id="sp-afound">0</span></div>
            <div class="sp-row"><span class="sp-label">📥 Downloaded</span><span class="sp-val" id="sp-dlok">0</span></div>
            <div class="sp-row"><span class="sp-label">⬇️ Active</span><span class="sp-val" id="sp-active">0</span></div>
            <div class="sp-row"><span class="sp-label">❌ Failed</span><span class="sp-val" id="sp-dlfail">0</span></div>
            <div class="sp-row"><span class="sp-label">⏭ Skipped</span><span class="sp-val" id="sp-dlskip">0</span></div>
            <div class="sp-row"><span class="sp-label">📊 Progress</span><span class="sp-val" id="sp-dlprog">0/0</span></div>
        </div>
        <div class="sp-section"><h4>Top Detectors (Phase 1)</h4><div id="sp-dets"></div></div>
        <div class="sp-section"><h4>Errors <span id="sp-ecnt" style="color:#f66"></span></h4><div id="sp-errs" style="max-height:120px;overflow-y:auto"></div></div>
        <div style="margin-top:10px">
            <button class="sp-btn sp-btn-primary" id="sp-start">▶ Start</button>
            <button class="sp-btn sp-btn-ghost" id="sp-resume" style="display:none">⏩ Resume</button>
            <button class="sp-btn sp-btn-ghost" id="sp-save">💾 Save</button>
            <button class="sp-btn sp-btn-danger" id="sp-stop" style="display:none">⏹ Stop</button>
        </div>
    </div>`;
    document.body.appendChild(p);
    document.getElementById('sp-hdr').onclick=()=>p.classList.toggle('collapsed');
    document.getElementById('sp-start').onclick=()=>freshScan();
    document.getElementById('sp-resume').onclick=()=>resumeScan();
    document.getElementById('sp-save').onclick=()=>{const r=buildResults();doDownload(r,`sp-scan-manual-${r.length}.json`);};
    document.getElementById('sp-stop').onclick=()=>{STATE.running=false;saveState();};
    const sv=loadState();if(sv&&sv.phase!=="init"&&sv.phase!=="done")document.getElementById('sp-resume').style.display='';
}

let _uiInt;
function startUI(){if(_uiInt)clearInterval(_uiInt);_uiInt=setInterval(updateUI,500);}
function updateUI(){
    const $=id=>document.getElementById(id);if(!$('sp-scanner-panel'))return;
    $('sp-phase').textContent=STATE.phase.toUpperCase();
    $('sp-time').textContent=elapsed();
    $('sp-shits').textContent=STATE.stats.searchHits.toLocaleString();
    $('sp-afound').textContent=STATE.stats.archivesFound.toLocaleString();
    $('sp-dlok').textContent=STATE.downloadsOk.toLocaleString();
    $('sp-active').textContent=dlSem.active;
    $('sp-dlfail').textContent=STATE.downloadsFailed.toLocaleString();
    $('sp-dlskip').textContent=STATE.downloadsSkipped.toLocaleString();
    $('sp-dlprog').textContent=`${STATE.downloadsDone}/${STATE.archiveFiles.length}`;
    $('sp-cur').textContent=STATE.currentFile||'\u00a0';
    let pct=0;
    if(STATE.phase==='search'&&STATE.searchTermsTotal>0)pct=Math.floor(STATE.searchTermsDone/STATE.searchTermsTotal*100);
    else if(STATE.phase==='download'&&STATE.archiveFiles.length>0)pct=Math.floor(STATE.downloadsDone/STATE.archiveFiles.length*100);
    else if(STATE.phase==='done')pct=100;
    $('sp-prog').style.width=pct+'%';$('sp-prog').style.background=STATE.phase==='done'?'#0f0':'#0af';
    $('sp-cstats').innerHTML=`${STATE.stats.searchHits} hits · ${STATE.downloadsOk} downloaded · ${elapsed()}`;
    const sorted=Object.entries(STATE.stats.detectorHits).sort((a,b)=>b[1]-a[1]).slice(0,10);
    $('sp-dets').innerHTML=sorted.length?sorted.map(([n,c])=>`<div class="sp-det-row"><span class="sp-det-name">${n}</span><span class="sp-det-count">${c}</span></div>`).join(''):'<div style="color:#555">—</div>';
    $('sp-ecnt').textContent=STATE.errors.length>0?`(${STATE.errors.length})`:'';
    $('sp-errs').innerHTML=STATE.recentErrors.slice(0,15).map(e=>`<div class="sp-error-item"><span class="sp-error-time">${e.time}</span>${e.msg}</div>`).join('');
    $('sp-start').style.display=STATE.running?'none':'';$('sp-stop').style.display=STATE.running?'':'none';
}

// ================================================================
// PHASE 1 — SharePoint Search (parallel, with detector tagging)
// ================================================================
async function runSearch(){
    const seen=new Set();const terms=[];
    for(const det of DETECTORS)for(const kw of det.keywords)if(kw.length>=3&&!seen.has(kw)){seen.add(kw);terms.push(kw);}
    for(const kw of["developer-id","developer_id","fortispay","simplepay","MID","merchant_id","confluent","snowflake"])
        if(!seen.has(kw.toLowerCase())){seen.add(kw.toLowerCase());terms.push(kw);}
    STATE.searchTermsTotal=terms.length;
    console.log(`Phase 1: ${terms.length} terms, ${CONFIG.parallelSearches} parallel`);
    for(let i=STATE.searchTermIndex;i<terms.length;i+=CONFIG.parallelSearches){
        if(!STATE.running)break;
        const batch=terms.slice(i,i+CONFIG.parallelSearches);
        await Promise.all(batch.map(term=>searchSem.run(async()=>{
            if(!STATE.running)return;STATE.currentFile=`Search: "${term}"`;
            let startRow=0;
            while(startRow<CONFIG.maxResultsPerTerm){
                try{const url=`/_api/search/query?querytext='${encodeURIComponent(term)}'&rowlimit=${CONFIG.spPageSize}&startrow=${startRow}&selectproperties='Title,Path,HitHighlightedSummary,FileExtension,Author,LastModifiedTime,Size'`;
                    const resp=await fetchRetry(url,{headers:{"Accept":"application/json;odata=verbose"}});
                    if(!resp)break;const data=await resp.json();
                    const rr=data.d.query.PrimaryQueryResult.RelevantResults;const rows=rr.Table.Rows.results;
                    for(const row of rows){const cells={};for(const c of row.Cells.results)cells[c.Key]=c.Value;
                        const snip=(cells.HitHighlightedSummary||"").substring(0,500);
                        const dh=runDetectors(`${cells.Title||""} ${snip}`,cells.Path||"");
                        const result={Phase:"search",SearchTerm:term,Title:cells.Title||"",Path:cells.Path||"",Snippet:snip,
                            Extension:cells.FileExtension||"",Author:cells.Author||"",Modified:cells.LastModifiedTime||"",Size:cells.Size||""};
                        if(dh.length>0){result.DetectorHits=dh.map(h=>({Detector:h.Detector,Severity:h.Severity,Match:h.Match,Entropy:h.Entropy}));
                            for(const h of dh)STATE.stats.detectorHits[h.Detector]=(STATE.stats.detectorHits[h.Detector]||0)+1;}
                        STATE.searchResults.push(result);STATE.stats.searchHits++;}
                    startRow+=CONFIG.spPageSize;if(rows.length<CONFIG.spPageSize||startRow>=rr.TotalRows)break;
                }catch(e){addError(`Search "${term}": ${e}`);break;}
            }
            STATE.searchTermsDone++;
        })));
        STATE.searchTermIndex=Math.min(i+CONFIG.parallelSearches,terms.length);
        if((i/CONFIG.parallelSearches)%5===0){saveState();autoSaveBatch();}
    }
    console.log(`%cPhase 1 done: ${STATE.stats.searchHits} hits [${elapsed()}]`,"color:#0f0;font-weight:bold");
    STATE.phase="find_archives";saveState();
}

// ================================================================
// PHASE 2 — Find archives
// ================================================================
async function runFindArchives(){
    console.log("Phase 2: Finding archives...");
    for(const[ext,max]of Object.entries(CONFIG.archiveLimits)){
        if(!STATE.running)break;if(max<=0){console.log(`  *.${ext} — SKIPPED`);continue;}
        STATE.currentFile=`Finding *.${ext}`;
        try{const url=`/_api/search/query?querytext='FileExtension:${ext}'&rowlimit=${max}&selectproperties='Title,Path,Size,Author,LastModifiedTime'`;
            const resp=await fetchRetry(url,{headers:{"Accept":"application/json;odata=verbose"}});
            if(!resp||!resp.ok){addError(`Find .${ext}: HTTP ${resp?.status}`);continue;}
            const data=await resp.json();const rows=data.d.query.PrimaryQueryResult.RelevantResults.Table.Rows.results;
            for(const row of rows){const cells={};for(const c of row.Cells.results)cells[c.Key]=c.Value;
                STATE.archiveFiles.push({Title:cells.Title||"",Path:cells.Path||"",Size:parseInt(cells.Size||"0"),Extension:ext});}
            console.log(`  ${rows.length} .${ext} files`);
        }catch(e){addError(`Find .${ext}: ${e}`);}
    }
    STATE.stats.archivesFound=STATE.archiveFiles.length;
    STATE.phase="download";saveState();
}

// ================================================================
// PHASE 3 — Download archives to disk (browser Save As)
// Uses blob URL + <a download> to save each file locally.
// NO MORE JSZIP. Scan locally with the companion Python script.
// ================================================================
async function runDownloads(){
    console.log(`%cPhase 3: Downloading ${STATE.archiveFiles.length} files to disk (${CONFIG.parallelDownloads} parallel)`,"color:#0af;font-weight:bold");
    console.log(`%cFiles save to your Downloads folder. Run the Python scanner against them after.`,"color:#ff0");

    const tasks=[];
    for(let i=0;i<STATE.archiveFiles.length;i++){
        if(!STATE.running)break;
        const af=STATE.archiveFiles[i];
        const sizeMB=af.Size/1_048_576;

        if(sizeMB>CONFIG.maxDownloadSizeMB){
            STATE.downloadsSkipped++;STATE.downloadsDone++;
            STATE.archiveResults.push({Phase:"skip",Reason:`${sizeMB.toFixed(1)}MB > ${CONFIG.maxDownloadSizeMB}MB limit`,Path:af.Path,Title:af.Title});
            continue;
        }

        tasks.push(dlSem.run(async()=>{
            if(!STATE.running)return;
            const pct=Math.floor(STATE.downloadsDone/STATE.archiveFiles.length*100);
            STATE.currentFile=`[${pct}%] ${STATE.downloadsDone+1}/${STATE.archiveFiles.length} ${af.Title} (${sizeMB.toFixed(1)}MB)`;
            STATE.stats.activeDownloads=dlSem.active;

            // Build download URL
            const parsedUrl=new URL(af.Path);
            const serverRelPath=decodeURIComponent(parsedUrl.pathname);
            const siteMatch=af.Path.match(/(https:\/\/[^/]+(?:\/sites\/[^/]+)?)/);
            const siteUrl=siteMatch?siteMatch[1]:parsedUrl.origin;
            const escapedPath=serverRelPath.replace(/'/g,"''");
            const apiUrl=`${siteUrl}/_api/web/GetFileByServerRelativeUrl('${escapedPath}')/$value`;

            try{
                const blob=await gmDownloadBlob(apiUrl);
                if(!blob){
                    // Try fallback
                    const blob2=await gmDownloadBlob(af.Path);
                    if(!blob2){STATE.downloadsFailed++;addError(`DL failed: ${af.Title}`);STATE.downloadsDone++;return;}
                    triggerBrowserDownload(blob2,af.Title,af.Extension);
                    STATE.downloadsOk++;STATE.downloadsDone++;
                    console.log(`  ✅ ${af.Title} (${(blob2.size/1048576).toFixed(1)}MB)`);return;
                }
                triggerBrowserDownload(blob,af.Title,af.Extension);
                STATE.downloadsOk++;
                console.log(`  ✅ ${af.Title} (${(blob.size/1048576).toFixed(1)}MB)`);
            }catch(e){
                STATE.downloadsFailed++;addError(`DL error: ${af.Title}: ${e}`);
            }
            STATE.downloadsDone++;
            STATE.stats.activeDownloads=dlSem.active;
            if(STATE.downloadsDone%20===0){saveState();autoSaveBatch();}
        }));
    }
    await Promise.all(tasks);
    STATE.stats.activeDownloads=0;
    console.log(`%cPhase 3 done: ${STATE.downloadsOk} downloaded, ${STATE.downloadsFailed} failed, ${STATE.downloadsSkipped} skipped [${elapsed()}]`,"color:#0f0;font-weight:bold");
    STATE.phase="done";saveState();
}

function triggerBrowserDownload(blob,title,ext){
    // Sanitize filename
    let filename=title.replace(/[<>:"/\\|?*]/g,'_');
    if(!filename.endsWith('.'+ext))filename+='.'+ext;
    const url=URL.createObjectURL(blob);
    const a=document.createElement('a');
    a.href=url;a.download=filename;
    document.body.appendChild(a);a.click();
    document.body.removeChild(a);
    setTimeout(()=>URL.revokeObjectURL(url),5000);
}

// ================================================================
// RESULTS + JSON DOWNLOAD
// ================================================================
function buildResults(){return[...STATE.searchResults,...STATE.archiveResults];}
let _batchNum=0,_lastBS=0;
function autoSaveBatch(){const r=buildResults();if(r.length-_lastBS<CONFIG.batchSaveEvery)return;_batchNum++;_lastBS=r.length;
    console.log(`Auto-save batch ${_batchNum} (${r.length})`);doDownload(r,`sp-scan-batch${_batchNum}-${r.length}.json`);}
function doDownload(results,filename){const chunks=["[\n"];
    for(let i=0;i<results.length;i++){try{chunks.push(JSON.stringify(results[i]));}catch(e){chunks.push(`{"error":"stringify","i":${i}}`);}if(i<results.length-1)chunks.push(",\n");}
    chunks.push("\n]");const blob=new Blob(chunks,{type:"application/json"});
    const a=document.createElement("a");a.href=URL.createObjectURL(blob);a.download=filename;document.body.appendChild(a);a.click();document.body.removeChild(a);}

// ================================================================
// PIPELINE
// ================================================================
async function runPipeline(){
    STATE.running=true;startUI();
    try{
        if(STATE.phase==="search")await runSearch();
        if(STATE.phase==="find_archives"&&STATE.running)await runFindArchives();
        if(STATE.phase==="download"&&STATE.running)await runDownloads();
        if(STATE.running){STATE.phase="done";STATE.running=false;saveState();
            const results=buildResults();
            console.log(`%c SCAN COMPLETE: ${results.length} results, ${STATE.downloadsOk} files downloaded [${elapsed()}]`,"color:#0f0;font-weight:bold;font-size:14px");
            doDownload(results,`sp-scan-${new Date().toISOString().slice(0,10)}.json`);
            clearState();
            GM_notification({title:"JS-trufflehog",text:`Done! ${results.length} results, ${STATE.downloadsOk} files saved.`,timeout:5000});}
    }catch(e){console.error(`FATAL: ${e}`);addError(`FATAL: ${e}`);STATE.running=false;saveState();}
    updateUI();
}

async function freshScan(){
    STATE={phase:"search",running:false,searchTermIndex:0,searchResults:[],searchTermsDone:0,searchTermsTotal:0,
        archiveFiles:[],archiveResults:[],archivesDone:0,downloadsDone:0,downloadsOk:0,downloadsFailed:0,downloadsSkipped:0,
        errors:[],recentErrors:[],stats:{searchHits:0,archivesFound:0,detectorHits:{},activeDownloads:0},
        startTime:Date.now(),lastSave:0,currentFile:""};
    clearState();_batchNum=0;_lastBS=0;await runPipeline();
}

async function resumeScan(){
    const sv=loadState();
    if(sv&&sv.phase!=="init"&&sv.phase!=="done"){
        STATE.phase=sv.phase;STATE.searchTermIndex=sv.searchTermIndex||0;
        STATE.archiveFiles=sv.archiveFiles||[];STATE.errors=sv.errors||[];STATE.recentErrors=sv.errors?.slice(0,50)||[];
        STATE.stats=sv.stats||STATE.stats;STATE.downloadsDone=sv.downloadsDone||0;STATE.downloadsOk=sv.downloadsOk||0;
        STATE.searchTermsDone=sv.searchTermsDone||0;STATE.searchTermsTotal=sv.searchTermsTotal||0;
        STATE.startTime=Date.now()-(sv.lastSave-sv.startTime);
        await runPipeline();
    }else await freshScan();
}

// ================================================================
// INIT
// ================================================================
GM_registerMenuCommand("🔍 Start Fresh Scan",freshScan);
GM_registerMenuCommand("▶️ Resume Scan",resumeScan);
GM_registerMenuCommand("💾 Download Results",()=>{const r=buildResults();doDownload(r,`sp-scan-manual-${r.length}.json`);});
GM_registerMenuCommand("🧹 Clear State",()=>{clearState();console.log("Cleared.");});

unsafeWindow.spScan={freshScan,resumeScan,buildResults,doDownload,STATE,DETECTORS,runDetectors,shannonEntropy};
createUI();
console.log(`%cJS-trufflehog v3.2 — ${DETECTORS.length} detectors, SharePoint/OneDrive, download-to-disk mode`,"color:#0af;font-weight:bold");

})();
