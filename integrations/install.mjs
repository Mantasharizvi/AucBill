import fs from "node:fs";
import path from "node:path";
const [target, backend, frontend, ...flags] = process.argv.slice(2);
if (!["aucwin", "oment"].includes(target) || !backend || !frontend)
  throw Error(
    "Usage: node integrations/install.mjs aucwin|oment BACKEND_ROOT ADMIN_ROOT [--apply]",
  );
const files = new Map(),
  read = (p) => fs.readFileSync(p, "utf8").replace(/\r\n/g, "\n");
function patch(p, a, b) {
  const str = files.get(p) || read(p);
  if (!str.includes(a))
    throw Error(
      "Unexpected source version in " +
        p +
        " at " +
        a.slice(0, 50) +
        ". No changes written.",
    );
  const offset = str.lastIndexOf(a);
  files.set(p, str.slice(0, offset) + b + str.slice(offset + a.length));
}
const join = (p, v) => path.resolve(p, v);
const dest = join(backend, "routes/aucbill.cjs");
if (fs.existsSync(dest))
  throw Error(
    "Connector already installed. Restore originals before reapplying.",
  );
files.set(dest, read(new URL("connector.cjs", import.meta.url)));
if (target === "aucwin") {
  const route = join(backend, "routes/leads.js");
  const anchor = "module.exports = router;";
  patch(
    route,
    anchor,
    `
const aucBill = require('./aucbill.cjs');
router.post('/:id/aucbill', wrap(async (req, res) => {
 const lead = await loadAccessible(Lead,req.user,idParam(req.params.id));
 try {
  const result = await aucBill.send(aucBill.leadData(lead,req.body.action!=='draft'));
  res.json(result);
 } catch(e) { throw bad(e.message); }
}));
` + anchor,
  );
  const converted = "if (lead.status !== won) {";
  patch(
    route,
    converted,
    "aucBill.auto(updated,LeadStage).catch(e=>console.error('AucBill conversion',e.message));\n    " +
      converted,
  );
  const history = "const after = [];";
  patch(
    route,
    history,
    "if ('status' in data) aucBill.auto(lead,LeadStage).catch(e=>console.error('AucBill status',e.message));\n    " +
      history,
  );
  const create = "const lead = await Lead.create(data);";
  patch(
    route,
    create,
    create +
      "\n    aucBill.auto(lead,LeadStage).catch(e=>console.error('AucBill create',e.message));",
  );
  const lead = join(frontend, "src/pages/LeadDetail.jsx");
  patch(lead, "import { errMsg }", "import { http as billingHttp, errMsg }");
  const stage = "<StagePill value={l.status} onDark />";
  patch(
    lead,
    stage,
    stage + "\n                  <AucBillPanel key={l.id} id={l.id} />",
  );
  files.set(
    lead,
    files.get(lead) +
      `
function AucBillPanel({id}){
 const [rows,setRows]=useState(null)
 async function load(action){
  try{const {documents}=await billingHttp.post('/api/leads/'+id+'/aucbill',{action});setRows(documents)}
  catch(e){toast.error(errMsg(e))}
 }
 return <div className="flex flex-wrap items-center gap-2 text-sm">
 <button type="button" className="rounded-lg bg-white px-3 py-1 text-slate-800" onClick={()=>load('lookup')}>Billing</button>
 {rows&&<>{!rows.length&&<button type="button" onClick={()=>load('draft')}>+ Invoice draft</button>}
 {rows.map(d=><a key={d.number} href={d.url} target="_blank" rel="noopener noreferrer" className="underline">{d.number} · {d.status} · {d.currency} {(d.received/100).toFixed(2)} paid · {(d.due/100).toFixed(2)} due</a>)}</>}
 </div>
}
`,
  );
} else {
  const route = join(backend, "routes/project.routes.js");
  patch(
    route,
    "export default router;",
    `
import aucBill from './aucbill.cjs';
router.post('/:id/aucbill', allow('ADMIN','MANAGER'),asyncHandler(async(req,res)=>{
 const p=await Project.findById(req.params.id);
 if(!p)return res.status(404).json({message:'Unknown project'});
 try{res.json({data:await aucBill.project(p,req.body.action,req.body.milestone)})}
 catch(e){res.status(400).json({message:e.message})}
}));
export default router;
`,
  );
  const data = join(frontend, "shared/data.js");
  patch(
    data,
    "updateProject:function(id,p){",
    "aucBill:function(id,body){return request('POST','/projects/'+encodeURIComponent(id)+'/aucbill',body)},\n    updateProject:function(id,p){",
  );
  const cases = join(frontend, "admin/assets/js/cases.js");
  const firstTab = read(cases).includes("var lbl = { aucwin:")
    ? "aucwin"
    : "milestones";
  patch(cases, "var tabBar =", 'tabs.push("finance");\n  var tabBar =');
  patch(
    cases,
    "var lbl = { " + firstTab + ":",
    "var lbl = { finance: 'Finance', " + firstTab + ":",
  );
  patch(
    cases,
    "if (CASES_UI.tab === '" + firstTab + "') body =",
    `if (CASES_UI.tab === 'finance') body = '<div id="aucFinance" class="card card-pad">Loading billing…</div>';
  else if (CASES_UI.tab === '${firstTab}') body =`,
  );
  patch(
    cases,
    "el.innerHTML = header + tabBar + body;",
    `el.innerHTML = header + tabBar + body;
 if(CASES_UI.tab==='finance')aucFinance(p,'lookup');`,
  );
  files.set(
    cases,
    files.get(cases) +
      `
async function aucFinance(p,action,milestone){
 const box=document.getElementById('aucFinance')
 try{
 const result=await DataAPI.aucBill(p.id,{action,milestone})
 box.replaceChildren()
 const rows=result.documents
 for(const d of rows){
 const a=document.createElement('a')
 a.textContent=d.number+' · '+d.status+' · '+d.currency+' '+(d.received/100).toFixed(2)+' paid · '+(d.due/100).toFixed(2)+' due'
 a.target='_blank';a.rel='noopener noreferrer';a.href=d.url;a.className='btn btn-sm'
 box.append(a,document.createElement('br'))
 }
 function button(label,fn){
 const b=document.createElement('button');b.textContent=label;b.className='btn btn-sm';b.onclick=fn;box.append(b)
 }
 button('Refresh billing',()=>aucFinance(p,'lookup'))
 if(rows.some(d=>d.milestone==='full'&&d.status!=='Void'))return
 if(!p.paymentSchedule?.length&&!rows.length)button('Create invoice draft',()=>aucFinance(p,'draft'))
 for(const m of p.paymentSchedule||[]){
 const key=String(m.id||m._id||'')
 if(key&&!m.paid&&!rows.some(d=>d.milestone===key))button('Create draft · '+m.detail,()=>aucFinance(p,'draft',key))
 }
 }catch(e){box.textContent=e.message}
}
`,
  );
}
for (const p of files.keys()) {
  if (fs.existsSync(p + ".before-aucbill"))
    throw Error("Backup already exists at " + p);
  console.log(p);
}
if (flags.includes("--apply")) {
  for (const [p, s] of files) {
    if (fs.existsSync(p))
      fs.copyFileSync(p, p + ".before-aucbill", fs.constants.COPYFILE_EXCL);
    fs.writeFileSync(p, s);
  }
  console.log(
    "Installed. Configure keys on your server, restart backend and rebuild the admin.",
  );
} else console.log("Dry run only. Add --apply to install.");
