// Client-server runs (experimental).
//
// Most suites test a product on the host that executes the test. A client-server suite tests one that is
// installed in two places: servers on the hosts of one grid, clients on the hosts of another, and the
// tests - executed on the clients - talk to the servers. Such a run is scheduled with two grids and two
// lists of builds:
//
//   clients   TestsRuns.GridName and TestsRuns.Artifacts - where the tests are executed, as for any run;
//   servers   TestsRuns.ServerGridName and TestsRuns.ServerArtifacts.
//
// Whether a suite is one is the suite's to say (Suites.Topology, or "topology": "client-server" on a suite
// of tests.testfarm); the run takes the answer with it (TestsRuns.Topology).
//
// What makes it work is a PREPARATION per host (RunPreparations): "install the builds of your role and say
// when you are done". The hosts that take part are the hosts of the two grids at the moment the run is
// scheduled; each gets a job of type 'prepare' that is addressed to it (MicroJobsQueue.TargetHostname) -
// unlike a test, an installation can not be done by whichever host is free.
//
//   - The tests of the run wait outside the queue (job status 'waiting') until EVERY preparation is ready;
//     then they are queued, and the clients take them like the tests of any run. No test starts against a
//     server that is still being installed.
//   - A preparation that fails fails the run: its tests are closed as errors with the reason, since there
//     is nothing to run them against.
//   - A server host stays with the run after it is ready - its installation is what is being tested - and
//     takes no other job until the run has ended or was cancelled; then it is released.
//   - A client host is not held. Its preparation is what the start of the run waits for; should the host
//     run something else in between, it installs the client builds again before its first test of the run,
//     exactly as it does for any run.
//
// Tests and install scripts find the other side in their environment: TF_SERVER_HOSTS and TF_CLIENT_HOSTS
// (host names, comma-separated) and TF_RUN_ROLE.
//
// An agent has to know what a preparation is. Agents say so when they register (Hosts.AgentFeatures), and
// a run is refused when a host that would take part does not.

const { Op } = require('sequelize');

const { Grid, Host, MicroJobsQueue, RunPreparation, TestRun, TestResult } = require('./database');
const { rankOfRunPriority } = require('./run-priority');

const TOPOLOGY_SINGLE = 'single';
const TOPOLOGY_CLIENT_SERVER = 'client-server';

const ROLE_SERVER = 'server';
const ROLE_CLIENT = 'client';

const JOB_TYPE_PREPARE = 'prepare';
const JOB_TYPE_TEST = 'test';

// A test job of a run whose preparations are not all ready yet: in the table, not in the queue.
const JOB_STATUS_WAITING = 'waiting';

// What an agent reports when it can take preparations.
const AGENT_FEATURE_PREPARE = 'prepare';

// queued      waiting for its host to take it;
// installing  the host is installing the builds;
// ready       installed. A server stays 'ready' for as long as it serves the run;
// failed      the installation failed (StatusReason says how);
// released    a server the run no longer needs - the run ended or was cancelled;
// canceled    never installed: the run was cancelled or failed before the host got to it.
const PREPARATION_PENDING_STATUSES = ['queued', 'installing'];
const PREPARATION_ENDED_STATUSES = ['failed', 'released', 'canceled'];

const MAX_REASON_LENGTH = 1000;

// Raised for a request the caller can fix; routers translate it to HTTP 400.
class PreparationError extends Error {}

function normalizeTopology(value) {
  if (value === undefined || value === null || value === '') {
    return TOPOLOGY_SINGLE;
  }

  const topology = String(value).trim().toLowerCase();
  if (topology !== TOPOLOGY_SINGLE && topology !== TOPOLOGY_CLIENT_SERVER) {
    throw new PreparationError(`"${value}" is not a topology. Use "${TOPOLOGY_SINGLE}" or "${TOPOLOGY_CLIENT_SERVER}".`);
  }
  return topology;
}

const isClientServer = (subject) => Boolean(subject) && subject.Topology === TOPOLOGY_CLIENT_SERVER;

// What an agent reports about itself, as it is stored: short lower-case words, comma-separated.
function normalizeAgentFeatures(value) {
  const list = Array.isArray(value) ? value : (typeof value === 'string' ? value.split(',') : []);
  const features = [...new Set(list.map(feature => String(feature).trim().toLowerCase()).filter(feature => /^[a-z0-9-]{1,30}$/.test(feature)))];
  return features.length > 0 ? features.join(',').slice(0, 200) : null;
}

const agentHasFeature = (host, feature) => String(host.AgentFeatures || '').split(',').includes(feature);

const shorten = (text) => {
  const line = String(text === undefined || text === null ? '' : text).replace(/\s+/g, ' ').trim();
  return line.length > MAX_REASON_LENGTH ? `${line.slice(0, MAX_REASON_LENGTH - 1)}\u2026` : (line || null);
};

async function hostsOfGrid(gridName) {
  const grid = await Grid.findOne({ where: { Name: gridName } });
  return grid ? Host.findAll({ where: { GridId: grid.Id }, order: [['Hostname', 'ASC']] }) : [];
}

// Who takes part in a client-server run on these two grids: [{ Role, Hostname, GridName }], servers first.
// Throws PreparationError - before anything is created - when the run could never start.
async function planPreparations(clientGridName, serverGridName) {
  const serverGrid = typeof serverGridName === 'string' ? serverGridName.trim() : '';

  if (serverGrid === '') {
    throw new PreparationError('A client-server suite needs ServerGridName: the grid whose hosts the servers are installed on.');
  }
  if (serverGrid.toLowerCase() === String(clientGridName).trim().toLowerCase()) {
    throw new PreparationError('The servers and the clients need a grid each: a host can not be both.');
  }

  const servers = await hostsOfGrid(serverGrid);
  const clients = await hostsOfGrid(clientGridName);

  if (servers.length === 0) {
    throw new PreparationError(`Grid "${serverGrid}" has no host to install the servers on; no run was created.`);
  }
  if (clients.length === 0) {
    throw new PreparationError(`Grid "${clientGridName}" has no host to install the clients on; no run was created.`);
  }

  const tooOld = [...servers, ...clients].filter(host => !agentHasFeature(host, AGENT_FEATURE_PREPARE)).map(host => host.Hostname);
  if (tooOld.length > 0) {
    throw new PreparationError(
      `${tooOld.length === 1 ? 'The agent of host' : 'The agents of hosts'} ${tooOld.join(', ')} can not take part in a client-server run: update ${tooOld.length === 1 ? 'it' : 'them'} first; no run was created.`);
  }

  return [
    ...servers.map(host => ({ Role: ROLE_SERVER, Hostname: host.Hostname, GridName: serverGrid })),
    ...clients.map(host => ({ Role: ROLE_CLIENT, Hostname: host.Hostname, GridName: clientGridName }))
  ];
}

// Creates the preparations of a run that was just created, and the job of each - addressed to its host.
async function createPreparations(testsRun, plan) {
  const preparations = [];

  for (const entry of plan) {
    const preparation = await RunPreparation.create({
      TestRunId: testsRun.Id, Role: entry.Role, Hostname: entry.Hostname, GridName: entry.GridName,
      Status: 'queued', StatusReason: null, CreationTimestamp: new Date(), StartTimestamp: null, EndTimestamp: null
    });

    await MicroJobsQueue.create({
      Type: JOB_TYPE_PREPARE, Status: 'queued', GridName: entry.GridName, RunId: testsRun.Id, ResultId: preparation.Id,
      TargetHostname: entry.Hostname, Priority: rankOfRunPriority(testsRun.Priority)
    });

    preparations.push(preparation);
  }

  return preparations;
}

const describePreparation = (preparation) => ({
  Id: preparation.Id, Role: preparation.Role, Hostname: preparation.Hostname, GridName: preparation.GridName,
  Status: preparation.Status, StatusReason: preparation.StatusReason,
  StartTimestamp: preparation.StartTimestamp, EndTimestamp: preparation.EndTimestamp
});

// The preparations of a run as the web shows them: servers first, then by host name.
async function preparationsOfRun(testRunId) {
  const preparations = await RunPreparation.findAll({ where: { TestRunId: testRunId } });
  return preparations
    .sort((a, b) => (a.Role === b.Role ? a.Hostname.localeCompare(b.Hostname) : (a.Role === ROLE_SERVER ? -1 : 1)))
    .map(describePreparation);
}

// The hosts of each side of a run, for the environment of its tests and install scripts.
async function sidesOfRun(testRunId) {
  const preparations = await RunPreparation.findAll({ where: { TestRunId: testRunId }, attributes: ['Role', 'Hostname'] });
  const of = (role) => preparations.filter(preparation => preparation.Role === role).map(preparation => preparation.Hostname).sort();
  return { ServerHosts: of(ROLE_SERVER), ClientHosts: of(ROLE_CLIENT) };
}

// A host took the job of a preparation: it starts installing. Returns what the agent needs - the role, the
// ids of the builds of that role and both sides of the run - or null when there is nothing to install any
// more (the run was cancelled or failed in the meantime; the job is dropped then).
//
// Asking twice is harmless: an agent whose first request was answered into a broken connection asks
// again, and gets the same answer.
async function startPreparation(preparationId) {
  const preparation = await RunPreparation.findByPk(preparationId);
  const job = await MicroJobsQueue.findOne({ where: { Type: JOB_TYPE_PREPARE, ResultId: preparationId } });
  const testsRun = preparation ? await TestRun.findByPk(preparation.TestRunId) : null;

  if (!preparation || !testsRun || !job || !PREPARATION_PENDING_STATUSES.includes(preparation.Status)) {
    // A server that is ready keeps its job: that is what holds the host. Anything else is over.
    if (job && !(preparation && preparation.Status === 'ready')) {
      await job.destroy();
    }
    return null;
  }

  if (preparation.Status === 'queued') {
    preparation.Status = 'installing';
    preparation.StartTimestamp = new Date();
    await preparation.save();

    job.Status = 'running';
    await job.save();
  }

  return {
    Id: preparation.Id, Role: preparation.Role, Hostname: preparation.Hostname,
    TestRunId: testsRun.Id, TestRunName: testsRun.Name,
    Artifacts: (preparation.Role === ROLE_SERVER ? testsRun.ServerArtifacts : testsRun.Artifacts) || [],
    ...(await sidesOfRun(testsRun.Id))
  };
}

// Lets the tests of a run into the queue once every preparation is ready; fails the run when one failed.
async function settleBarrier(testRunId) {
  const preparations = await RunPreparation.findAll({ where: { TestRunId: testRunId } });

  const failed = preparations.find(preparation => preparation.Status === 'failed');
  if (failed) {
    await failRun(testRunId, `${failed.Role === ROLE_SERVER ? 'Server' : 'Client'} installation failed on ${failed.Hostname}${failed.StatusReason ? `: ${failed.StatusReason}` : ''}`);
    return 'failed';
  }

  if (preparations.some(preparation => PREPARATION_PENDING_STATUSES.includes(preparation.Status))) {
    return 'waiting';
  }

  await MicroJobsQueue.update({ Status: 'queued' }, { where: { Type: JOB_TYPE_TEST, RunId: testRunId, Status: JOB_STATUS_WAITING } });
  return 'open';
}

// A run that can not be prepared has nothing to execute its tests against: they are closed as errors with
// the reason, which ends the run - and that releases whatever was prepared (see releasePreparations).
async function failRun(testRunId, reason) {
  // Required here: tests-completion.js requires this module too (to release servers when a run ends).
  const { completeTestResult, PENDING_TEST_STATUSES } = require('./tests-completion');

  const pending = await TestResult.findAll({ where: { TestRunId: testRunId, Status: PENDING_TEST_STATUSES } });
  for (const result of pending) {
    await completeTestResult(result, 'error', reason);
  }

  // A run without a single pending test never passes through completeTestResult.
  await releasePreparations(testRunId);
}

// The host reports the end of its installation: 'ready' or 'failed' (with the reason).
async function completePreparation(preparationId, status, reason) {
  const preparation = await RunPreparation.findByPk(preparationId);
  if (!preparation) {
    return null;
  }

  const job = await MicroJobsQueue.findOne({ where: { Type: JOB_TYPE_PREPARE, ResultId: preparation.Id } });

  // Cancelled or released in the meantime: the report changes nothing, and the agent learns it from what
  // comes back.
  if (preparation.Status !== 'installing') {
    if (job && PREPARATION_ENDED_STATUSES.includes(preparation.Status)) {
      await job.destroy();
    }
    return preparation;
  }

  preparation.Status = status === 'ready' ? 'ready' : 'failed';
  preparation.StatusReason = status === 'ready' ? null : (shorten(reason) || 'The installation failed');
  preparation.EndTimestamp = new Date();
  await preparation.save();

  // A server keeps its job for as long as it serves the run: that is what says the host is taken. A
  // client's is done, and so is any that failed.
  if (job && !(preparation.Role === ROLE_SERVER && preparation.Status === 'ready')) {
    await job.destroy();
  }

  await settleBarrier(preparation.TestRunId);

  return RunPreparation.findByPk(preparation.Id);
}

// What a server that serves a run asks while it waits: is it still needed?
async function preparationState(preparationId) {
  const preparation = await RunPreparation.findByPk(preparationId);
  if (!preparation) {
    return null;
  }
  return { Id: preparation.Id, Status: preparation.Status, Released: preparation.Status !== 'ready' && preparation.Status !== 'installing' };
}

// The run has ended or was cancelled: its servers are free again, and hosts that never got to install
// have nothing to install any more.
async function releasePreparations(testRunId) {
  const preparations = await RunPreparation.findAll({ where: { TestRunId: testRunId, Status: { [Op.notIn]: PREPARATION_ENDED_STATUSES } } });

  for (const preparation of preparations) {
    // A client that is ready is simply done; everything else changes.
    if (preparation.Role === ROLE_CLIENT && preparation.Status === 'ready') {
      continue;
    }
    preparation.Status = preparation.Status === 'ready' ? 'released' : 'canceled';
    preparation.EndTimestamp = preparation.EndTimestamp || new Date();
    await preparation.save();
  }

  await MicroJobsQueue.destroy({ where: { Type: JOB_TYPE_PREPARE, RunId: testRunId } });
}

// An agent registered, which it does when it starts: whatever it was installing or serving is back to
// "not installed". Its preparation goes back to the queue - addressed to the same host, which is running
// again - so the run is prepared again instead of failing because a machine was restarted.
async function requeuePreparationOfJob(job) {
  const preparation = await RunPreparation.findByPk(job.ResultId);

  if (!preparation || PREPARATION_ENDED_STATUSES.includes(preparation.Status)) {
    await job.destroy();
    return false;
  }

  preparation.Status = 'queued';
  preparation.StatusReason = null;
  preparation.StartTimestamp = null;
  preparation.EndTimestamp = null;
  await preparation.save();

  job.Status = 'queued';
  job.Hostname = null;
  await job.save();
  return true;
}

// Whether a host is serving a run right now: such a host takes no other job.
async function isServingRun(hostname, transaction) {
  if (!hostname) {
    return false;
  }
  const serving = await MicroJobsQueue.count({ where: { Type: JOB_TYPE_PREPARE, Hostname: hostname, Status: 'running' }, transaction });
  return serving > 0;
}

module.exports = {
  TOPOLOGY_SINGLE,
  TOPOLOGY_CLIENT_SERVER,
  ROLE_SERVER,
  ROLE_CLIENT,
  JOB_TYPE_PREPARE,
  JOB_STATUS_WAITING,
  AGENT_FEATURE_PREPARE,
  PreparationError,
  normalizeTopology,
  isClientServer,
  normalizeAgentFeatures,
  planPreparations,
  createPreparations,
  preparationsOfRun,
  sidesOfRun,
  startPreparation,
  completePreparation,
  preparationState,
  settleBarrier,
  releasePreparations,
  requeuePreparationOfJob,
  isServingRun
};
