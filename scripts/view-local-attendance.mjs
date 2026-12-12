import { createServer } from 'node:http';
import { openAttendanceOutbox } from './attendance-outbox.mjs';

const { ATTENDANCE_OUTBOX_PATH: file } = process.env;
if (!file) throw new Error('Set ATTENDANCE_OUTBOX_PATH to the sync worker SQLite file.');

const outbox = openAttendanceOutbox(file, 'ecommerce-f2834', 'store-b8644');
const dateFormat = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'Asia/Yangon', year: 'numeric', month: '2-digit', day: '2-digit',
});
const timeFormat = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'Asia/Yangon', hour: '2-digit', minute: '2-digit',
});
const branches = { win: 'Win', pwint: 'Pwint', yangon: 'Yangon' };
const escape = (value) => String(value ?? '').replace(/[&<>"']/g, (character) =>
  ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[character]);
const date = /^\d{4}-\d{2}-\d{2}$/;

function time(event) {
  const at = new Date(event?.at);
  if (!Number.isFinite(at.getTime())) return '—';
  return timeFormat.format(at) + (event.capturedOffline ? ' · Offline' : '');
}

const server = createServer((request, response) => {
  if (request.headers.host !== '127.0.0.1:3217') {
    response.writeHead(403).end();
    return;
  }
  if (request.method !== 'GET' || !request.url?.startsWith('/?') && request.url !== '/') {
    response.writeHead(404).end();
    return;
  }
  const today = dateFormat.format(new Date());
  const { searchParams } = new URL(request.url, 'http://127.0.0.1');
  const from = searchParams.get('from') || today;
  const to = searchParams.get('to') || today;
  const branch = searchParams.get('branch') || 'all';
  if (!date.test(from) || !date.test(to) || from > to || (branch !== 'all' && !Object.hasOwn(branches, branch))) {
    response.writeHead(400).end('Invalid date range or branch.');
    return;
  }
  const rows = outbox.list(from, to).filter(({ branchId }) => branch === 'all' || branchId === branch);
  const cells = rows.map((log) => `<tr><td>${escape(log.dayKey)}</td><td>${escape(log.staffName || log.staffId)}</td><td>${escape(branches[log.branchId] ?? log.branchId)}</td><td>${time(log.checkIn)}</td><td>${time(log.checkOut)}</td><td>${log.processed ? 'Processed' : 'Pending sync'}</td></tr>`).join('');
  response.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
  response.end(`<!doctype html><html lang="my"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>Local Attendance</title><style>
body{font:16px system-ui,sans-serif;margin:2rem auto;padding:0 1rem;max-width:68rem;color:#152738}
form{display:flex;flex-wrap:wrap;gap:.8rem;margin:1rem 0}
table{border-collapse:collapse;width:100%}th,td{text-align:left;padding:.65rem;border-bottom:1px solid #d9e2ea}
</style><main><h1>စက်ထဲတွင် သိမ်းထားသော Attendance</h1>
<form><label>ဆိုင်ခွဲ <select name="branch"><option value="all">ဆိုင်ခွဲအားလုံး</option>${Object.entries(branches).map(([key, label]) => `<option value="${key}"${branch === key ? ' selected' : ''}>${label}</option>`).join('')}</select></label>
<label>စတင်ရက် <input type="date" name="from" value="${escape(from)}" required></label>
<label>နောက်ဆုံးရက် <input type="date" name="to" value="${escape(to)}" required></label><button>ကြည့်မည်</button></form>
${rows.length ? `<div style="overflow:auto"><table><thead><tr><th>နေ့စွဲ</th><th>ဝန်ထမ်း</th><th>ဆိုင်ခွဲ</th><th>Clock-in</th><th>Clock-out</th><th>Sync</th></tr></thead><tbody>${cells}</tbody></table></div>` : '<p>စက်ထဲတွင် သိမ်းထားသော မှတ်တမ်း မရှိသေးပါ။</p>'}
</main></html>`);
});
server.listen(3217, '127.0.0.1', () => console.log('Local attendance: http://127.0.0.1:3217'));
for (const signal of ['SIGINT', 'SIGTERM']) {
  process.once(signal, () => server.close(() => outbox.close()));
}
