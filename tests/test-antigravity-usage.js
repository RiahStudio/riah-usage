'use strict';
// Gemini card from Antigravity's `agy -p "/usage" --output-format json` reply.
const { parseAntigravityUsage } = require('../lib/pull-antigravity');

let failed = 0;
function check(name, pass, detail) {
  console.log(`${pass ? 'ok  ' : 'FAIL'} ${name}${pass ? '' : ' -- ' + (detail || '')}`);
  if (!pass) failed++;
}

// A real reply (2026-11-29), trimmed of the descriptions.
const REAL = {
  conversation_id: '',
  status: 'SUCCESS',
  response:
    'Gemini Models\tWeekly Limit Remaining\t49%\t2026-12-03T22:16:12Z\n' +
    'Gemini Models\tFive Hour Limit Remaining\t67%\t2026-11-29T11:44:57Z\n' +
    'Claude and GPT models\tWeekly Limit Remaining\t100%\t1970-01-01T00:00:00Z\n' +
    'Claude and GPT models\tFive Hour Limit Remaining\t100%\t1970-01-01T00:00:00Z\n',
  usage: { input_tokens: 0, output_tokens: 0 },
  command: {
    name: 'usage',
    data: {
      groups: [
        {
          name: 'Gemini Models',
          buckets: [
            { id: 'gemini-weekly', name: 'Weekly Limit Remaining', window: 'weekly', remaining_fraction: 0.49027934670448303, reset_time: '2026-12-03T22:16:12Z' },
            { id: 'gemini-5h', name: 'Five Hour Limit Remaining', window: '5h', remaining_fraction: 0.6668015122413635, reset_time: '2026-11-29T11:44:57Z' },
          ],
        },
        {
          name: 'Claude and GPT models',
          buckets: [
            { id: '3p-weekly', name: 'Weekly Limit Remaining', window: 'weekly', remaining_fraction: 1, reset_time: '1970-01-01T00:00:00Z' },
            { id: '3p-5h', name: 'Five Hour Limit Remaining', window: '5h', remaining_fraction: 1, reset_time: '1970-01-01T00:00:00Z' },
          ],
        },
      ],
    },
  },
};

const r = parseAntigravityUsage(REAL);
check('real reply parses', r.ok === true, JSON.stringify(r));
check('only the Gemini group, two meters', r.meters?.length === 2, JSON.stringify(r.meters));
check('5-hour first, as used %', r.meters?.[0]?.label === '5-hour' && r.meters[0].usedPercent === 33, JSON.stringify(r.meters?.[0]));
check('weekly second, as used %', r.meters?.[1]?.label === 'Weekly' && r.meters[1].usedPercent === 51, JSON.stringify(r.meters?.[1]));
check('reset time kept', r.meters?.[1]?.resetsAt === '2026-12-03T22:16:12.000Z', r.meters?.[1]?.resetsAt);
check('link goes to Antigravity', /antigravity\.google/.test(r.href || ''), r.href);

// Text table only (structured data missing): still reads.
const textOnly = Object.assign({}, REAL, { command: { name: 'usage', data: {} } });
const t = parseAntigravityUsage(textOnly);
check('text table fallback', t.ok && t.meters.map((m) => `${m.label} ${m.usedPercent}`).join(',') === '5-hour 33,Weekly 51', JSON.stringify(t));

// An unused window (epoch-zero reset) gets no reset time, not 1970.
const fresh = parseAntigravityUsage({
  status: 'SUCCESS',
  command: { name: 'usage', data: { groups: [{ name: 'Gemini Models', buckets: [{ window: '5h', remaining_fraction: 1, reset_time: '1970-01-01T00:00:00Z' }] }] } },
});
check('unused window: 0% and no 1970 reset', fresh.ok && fresh.meters[0].usedPercent === 0 && fresh.meters[0].resetsAt === null, JSON.stringify(fresh));

// The guard: if agy ran "/usage" as an ordinary prompt there is no command.
const prompt = parseAntigravityUsage({ status: 'SUCCESS', response: 'Here is how usage works...', usage: { input_tokens: 900 } });
check('no slash command -> back-off error', !prompt.ok && prompt.error === 'agy_usage_command_missing', JSON.stringify(prompt));

check('failed status', parseAntigravityUsage({ status: 'ERROR' }).ok === false);
check('nothing at all', parseAntigravityUsage(null).ok === false);
check('no Gemini group', parseAntigravityUsage({ status: 'SUCCESS', command: { name: 'usage', data: { groups: [] } } }).error === 'no_gemini_limits');

if (failed) {
  console.log(`${failed} failed`);
  process.exit(1);
}
console.log('antigravity usage: all good');
