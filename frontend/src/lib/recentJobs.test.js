import test from 'node:test';
import assert from 'node:assert/strict';
import { jobActions, ROUTES, visibleJobs, jobIdIn, describeJob, whenOf, statusTone, jobTab } from './recentJobs.js';

test('Resume is offered in the states each kind can be resumed in; Stop only while running, never for a launch', () => {
  for (const type of ['fund', 'sweep', 'sell']) {
    for (const status of ['planned', 'failed', 'stopped', 'needs-reconcile']) assert.equal(jobActions({ type, status }).resume, true, `${type} ${status}`);
    for (const status of ['running', 'done', 'created']) assert.equal(jobActions({ type, status }).resume, false, `${type} ${status}`);
    assert.equal(jobActions({ type, status: 'running' }).stop, true);
    assert.equal(jobActions({ type, status: 'failed' }).stop, false);
  }
  // The launch route resumes only a stopped, failed or interrupted launch, and has no stop.
  for (const status of ['failed', 'stopped', 'needs-reconcile']) assert.equal(jobActions({ type: 'launch', status }).resume, true);
  for (const status of ['planned', 'running', 'done']) assert.equal(jobActions({ type: 'launch', status }).resume, false);
  assert.equal(jobActions({ type: 'launch', status: 'running' }).stop, false);
  assert.deepEqual(jobActions({ type: 'other', status: 'failed' }), { resume: false, stop: false });
  assert.deepEqual(jobActions(null), { resume: false, stop: false });
});

test('each kind names the existing api.js route behind its buttons', () => {
  assert.deepEqual(ROUTES.fund, { resume: 'resumeFund', stop: 'stopFund' });
  assert.deepEqual(ROUTES.sweep, { resume: 'resumeSweep', stop: 'stopSweep' });
  assert.deepEqual(ROUTES.sell, { resume: 'resumeSell', stop: 'stopSell' });
  assert.deepEqual(ROUTES.launch, { resume: 'resumeLaunch', stop: null });
});

test('launch plans never started are not listed, and the list is capped', () => {
  const jobs = [
    { id: 'a', type: 'launch', status: 'planned' },
    { id: 'b', type: 'fund', status: 'failed' },
    { id: 'c', type: 'launch', status: 'failed' },
    { id: 'd', type: 'sell', status: 'planned' },
  ];
  assert.deepEqual(visibleJobs(jobs).map((j) => j.id), ['b', 'c', 'd']);
  assert.deepEqual(visibleJobs(jobs, 2).map((j) => j.id), ['b', 'c']);
  assert.deepEqual(visibleJobs(undefined), []);
});

test('the job id a refusal names is picked out', () => {
  assert.equal(jobIdIn('Job 0123456789abcdef has a trade from 0xA that may still land or has not been recorded (tx 0xh). Resume that job first.'), '0123456789abcdef');
  assert.equal(jobIdIn('Checking an earlier send of job fedcba9876543210 (tx 0xh); try again in 15 s.'), 'fedcba9876543210');
  assert.equal(jobIdIn('Another job (00112233aabbccdd) is already sending from one of these wallets.'), '00112233aabbccdd');
  assert.equal(jobIdIn('Resume that job first.'), null);
  assert.equal(jobIdIn('This job was created with DRY_RUN=true'), null);
  assert.equal(jobIdIn(undefined), null);
});

test('a job is described by what it does', () => {
  assert.equal(describeJob({ type: 'fund', data: { targets: [{}, {}] } }), '2 wallets');
  assert.equal(describeJob({ type: 'sweep', data: { walletIds: ['a'] } }), '1 wallet');
  assert.equal(describeJob({ type: 'sell', data: { pct: 50, walletIds: ['a', 'b', 'c'] } }), '50% from 3 wallets');
  assert.equal(describeJob({ type: 'launch', data: { plan: { params: { symbol: 'TST' }, buys: [{}] } } }), 'TST, 1 wallet buy');
  assert.equal(describeJob({ type: 'fund', data: { targets: [{}], dryRun: true } }), '1 wallet · dry run');
  assert.equal(describeJob({ type: 'launch', data: {} }), 'launch');
  assert.equal(describeJob(null), '');
});

test('a time reads as UTC to the second', () => {
  assert.equal(whenOf(Date.UTC(2026, 10, 28, 9, 5, 7)), '2026-11-28 09:05:07 UTC');
  assert.equal(whenOf(undefined), '—');
});

test('a job status reads in the console tones', () => {
  assert.equal(statusTone('done'), 'ok');
  assert.equal(statusTone('running'), 'wait');
  assert.equal(statusTone('needs-reconcile'), 'wait');
  assert.equal(statusTone('failed'), 'bad');
  for (const s of ['stopped', 'created', 'planned', undefined]) assert.equal(statusTone(s), 'none');
});

test('a fund or sweep job names the tab whose wallets it moves; other kinds name none', () => {
  assert.equal(jobTab({ type: 'fund', data: { scope: 'transfer' } }), 'Transfer');
  assert.equal(jobTab({ type: 'sweep', data: { scope: 'transfer' } }), 'Transfer');
  assert.equal(jobTab({ type: 'fund', data: { scope: 'launch' } }), 'Launch');
  // A job saved before scopes has none: it is a launch job, as the server reads it.
  assert.equal(jobTab({ type: 'sweep', data: {} }), 'Launch');
  assert.equal(jobTab({ type: 'fund' }), 'Launch');
  // A scope the server does not know is not claimed for either tab.
  assert.equal(jobTab({ type: 'fund', data: { scope: 'nope' } }), null);
  for (const type of ['launch', 'sell', 'other']) assert.equal(jobTab({ type, data: { scope: 'transfer' } }), null, type);
  assert.equal(jobTab(null), null);
});
