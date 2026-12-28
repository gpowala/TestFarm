const { Sequelize, DataTypes } = require('sequelize');
const { appSettings } = require('./appsettings');
const { BuildStatus } = require('azure-devops-node-api/interfaces/BuildInterfaces');
const bcrypt = require('bcrypt');

let sequelize = new Sequelize({
    dialect: 'mssql',
    host: appSettings.database.host,
    database: appSettings.database.database,
    username: appSettings.database.username,
    password: appSettings.database.password,
    dialectOptions: {
      options: {
        encrypt: false,
        trustServerCertificate: true,
        enableArithAbort: true,
        connectionTimeout: 60000,
        requestTimeout: 60000
      }
    },
    pool: {
      max: 5,
      min: 0,
      acquire: 60000,
      idle: 10000
    },
    logging: console.log
  });

sequelize.verbose_sync = async function() {
  try {
    await sequelize.authenticate();
    console.log('Database connection has been established successfully.');
    await sequelize.sync();
    console.log('All models were synchronized successfully.');
  } catch (error) {
    console.error('Unable to connect to the database:', error);
  }
};

const MicroJobsQueue = sequelize.define('MicroJobsQueue', {
  Id: {
    type: DataTypes.INTEGER,
    primaryKey: true,
    autoIncrement: true,
    allowNull: false
  },
  // Job type (e.g. test, bench, load, unit)
  Type: {
    type: DataTypes.STRING,
    allowNull: false
  },
  Status: {
    type: DataTypes.STRING,
    allowNull: false
  },
  GridName: {
    type: DataTypes.STRING,
    allowNull: false
  },
  // Job run ID (can be benchmarks run, tests run etc.). Can be used to correlate with other job-specific data.
  RunId: {
    type: DataTypes.INTEGER,
    allowNull: false
  },
  // Job result ID (can be benchmarks result, tests result etc.). Can be used to easily find job results which is typically used as test description.
  ResultId: {
    type: DataTypes.INTEGER,
    allowNull: false
  },
  // Host that reserved the job. NULL while the job waits in the queue. Used to give the job back, or to
  // close its test, when that host's agent restarts.
  Hostname: {
    type: DataTypes.STRING,
    allowNull: true
  },
  // Rank of the priority of the job's run: 0 normal, 1 high (see run-priority.js). The next job of
  // a grid is the queued one with the highest rank, the oldest first within a rank.
  Priority: {
    type: DataTypes.INTEGER,
    allowNull: false,
    defaultValue: 0
  },
  // The one host that may take the job; NULL for a job any host of the grid may take, which is every
  // test and benchmark. A preparation of a client-server run is addressed to its host
  // (see run-preparations.js).
  TargetHostname: {
    type: DataTypes.STRING,
    allowNull: true
  }
}, {
  tableName: 'MicroJobsQueue',
  timestamps: false
});

const ArtifactDefinition = sequelize.define('ArtifactDefinition', {
  Id: {
    type: DataTypes.INTEGER,
    primaryKey: true,
    autoIncrement: true,
    allowNull: false
  },
  Name: {
    type: DataTypes.STRING,
    allowNull: false,
    unique: true
  }, 
  InstallScript : {
    type: DataTypes.TEXT,
    allowNull: false
  },
  Tags: {
    type: DataTypes.TEXT,
    allowNull: true,
    get() {
      const rawValue = this.getDataValue('Tags');
      return rawValue ? JSON.parse(rawValue) : [];
    },
    set(value) {
      this.setDataValue('Tags', value ? JSON.stringify(value) : null);
    }
  }
}, {
  tableName: 'ArtifactsDefinitions',
  timestamps: false
});

const Artifact = sequelize.define('Artifact', {
  Id: {
    type: DataTypes.INTEGER,
    primaryKey: true,
    autoIncrement: true,
    allowNull: false
  },
  ArtifactDefinitionId: {
    type: DataTypes.INTEGER,
    allowNull: false,
    references: {
      model: 'ArtifactsDefinitions',
      key: 'Id'
    }
  },
  BuildId: {
    type: DataTypes.INTEGER,
    allowNull: false
  },
  BuildName: {
    type: DataTypes.STRING,
    allowNull: false
  },
  Repository: {
    type: DataTypes.STRING,
    allowNull: false
  },
  Branch: {
    type: DataTypes.STRING,
    allowNull: false
  },
  Revision: {
    type: DataTypes.STRING,
    allowNull: false
  },
  WorkItemUrl: {
    type: DataTypes.STRING,
    allowNull: true
  },
  BuildPageUrl: {
    type: DataTypes.STRING,
    allowNull: true
  },
  // Message of the commit (Revision) the build was made from, as given by whoever registered the build;
  // NULL when it was registered without one.
  CommitMessage: {
    type: DataTypes.TEXT,
    allowNull: true
  },
  Tags: {
    type: DataTypes.TEXT,
    allowNull: true,
    get() {
      const rawValue = this.getDataValue('Tags');
      return rawValue ? JSON.parse(rawValue) : [];
    },
    set(value) {
      this.setDataValue('Tags', value ? JSON.stringify(value) : null);
    }
  },
  CreationTimestamp: {
    type: DataTypes.DATE,
    allowNull: false
  }
}, {
  tableName: 'Artifacts',
  timestamps: false
});

ArtifactDefinition.hasMany(Artifact, { foreignKey: 'ArtifactDefinitionId', as: 'Artifacts' });
Artifact.belongsTo(ArtifactDefinition, { foreignKey: 'ArtifactDefinitionId', as: 'ArtifactDefinition' });


const Grid = sequelize.define('Grid', {
  Id: {
    type: DataTypes.INTEGER,
    primaryKey: true,
    autoIncrement: true,
    allowNull: false
  },
  Name: {
    type: DataTypes.STRING,
    allowNull: false,
    unique: true
  },
  CreationTimestamp: {
    type: DataTypes.DATE,
    allowNull: false
  },
  LastUpdateTimestamp: {
    type: DataTypes.DATE,
    allowNull: false
  }
}, {
  tableName: 'Grids',
  timestamps: false
});

const Host = sequelize.define('Host', {
  Id: {
    type: DataTypes.INTEGER,
    primaryKey: true,
    autoIncrement: true,
    allowNull: false
  },
  GridId: {
    type: DataTypes.INTEGER,
    foreignKey: true,
    allowNull: false,
    references: {
      model: 'Grids',
      key: 'Id'
    }
  },
  Type: {
    type: DataTypes.STRING,
    allowNull: false
  },
  Status: {
    type: DataTypes.STRING,
    allowNull: false
  },
  Hostname: {
    type: DataTypes.STRING,
    allowNull: false,
    unique: true
  },
  Cores: {
    type: DataTypes.SMALLINT,
    allowNull: false
  },
  RAM: {
    type: DataTypes.SMALLINT,
    allowNull: true
  },
  // How many tests of one run the host may execute at the same time, as its agent is configured
  // (Execution.MaxParallelTests) and reports when it registers. 1 - one test at a time - for an agent that
  // says nothing. See parallel-tests.js.
  MaxParallelTests: {
    type: DataTypes.INTEGER,
    allowNull: false,
    defaultValue: 1
  },
  // What the agent of the host says it can do beyond tests and benchmarks, comma-separated; NULL for an
  // agent that says nothing. 'prepare': it can take part in a client-server run (see run-preparations.js).
  AgentFeatures: {
    type: DataTypes.STRING(200),
    allowNull: true
  },
  CreationTimestamp: {
    type: DataTypes.DATE,
    allowNull: false
  },
  LastUpdateTimestamp: {
    type: DataTypes.DATE,
    allowNull: false
  }
}, {
  tableName: 'Hosts',
  timestamps: false
});

Grid.hasMany(Host, { foreignKey: 'GridId', as: 'Hosts' });
Host.belongsTo(Grid, { foreignKey: 'GridId', as: 'Grid' });

const TestRun = sequelize.define('TestsRuns', {
  Id: {
    type: DataTypes.INTEGER,
    primaryKey: true,
    autoIncrement: true,
    allowNull: false
  },
  RepositoryName: {
    type: DataTypes.STRING,
    allowNull: true
  },
  SuiteName: {
    type: DataTypes.STRING,
    allowNull: true
  },
  // Branch of the tests repository the run was scheduled for.
  Branch: {
    type: DataTypes.STRING,
    allowNull: false,
    defaultValue: 'main'
  },
  // Commit the branch pointed at when the run was scheduled; executors check out exactly this commit.
  // NULL for runs scheduled before the commit was recorded.
  Revision: {
    type: DataTypes.STRING(40),
    allowNull: true
  },
  // 'suite' - scheduled from a suite of tests.testfarm (SuiteName says which one);
  // 'temp'  - an ad-hoc list of tests picked for this run only: SuiteName is NULL and the run shows as TEMP.
  Kind: {
    type: DataTypes.STRING(16),
    allowNull: false,
    defaultValue: 'suite'
  },
  // The suite the run was scheduled with, when that suite is defined in the web (Suites); NULL for a TEMP
  // run and for a suite that still lives in tests.testfarm. SuiteName keeps the name it had at that moment.
  // Deliberately not a foreign key, like SourceTestsRunId.
  SuiteId: {
    type: DataTypes.INTEGER,
    allowNull: true
  },
  // The group run this run is part of (see GroupRuns); NULL for a run that was scheduled on its own.
  // Deliberately not a foreign key, like SuiteId.
  GroupRunId: {
    type: DataTypes.INTEGER,
    allowNull: true
  },
  // The run whose tests this run runs again (see /rerun-tests); NULL for a run that is not a rerun.
  // Deliberately not a foreign key: an old run can be deleted without touching its reruns.
  SourceTestsRunId: {
    type: DataTypes.INTEGER,
    allowNull: true
  },
  Name: {
    type: DataTypes.STRING,
    allowNull: false
  },
  GridName: {
    type: DataTypes.STRING,
    allowNull: true
  },
  TeamsNotificationUrl: {
    type: DataTypes.STRING,
    maxLength: 1000,
    allowNull: true
  },
  // 'normal' or 'high' (see run-priority.js): whether the run's jobs wait their turn or go first.
  Priority: {
    type: DataTypes.STRING(16),
    allowNull: false,
    defaultValue: 'normal'
  },
  // Whether a host may execute several tests of the run at the same time (see parallel-tests.js). Taken
  // from the suite when the run is scheduled, so that changing the suite later does not change a run that
  // is under way.
  Parallel: {
    type: DataTypes.BOOLEAN,
    allowNull: false,
    defaultValue: false
  },
  // A hidden run is left out of the list of runs unless hidden ones are asked for. Nothing else changes:
  // it keeps its results, its page and its place in the history of its tests.
  Hidden: {
    type: DataTypes.BOOLEAN,
    allowNull: false,
    defaultValue: false
  },
  // 'single' - the tests run on the hosts of one grid, as always; 'client-server' - servers are installed
  // on the hosts of ServerGridName first and the tests run on the hosts of GridName, the clients
  // (see run-preparations.js). Taken from the suite when the run is scheduled.
  Topology: {
    type: DataTypes.STRING(16),
    allowNull: false,
    defaultValue: 'single'
  },
  // For a client-server run: the grid of the servers, and the ids of the builds installed on them, as
  // JSON. GridName and Artifacts are the clients'. NULL for any other run.
  ServerGridName: {
    type: DataTypes.STRING,
    allowNull: true
  },
  ServerArtifacts: {
    type: DataTypes.TEXT,
    allowNull: true,
    get() {
      const rawValue = this.getDataValue('ServerArtifacts');
      return rawValue ? JSON.parse(rawValue) : [];
    },
    set(value) {
      this.setDataValue('ServerArtifacts', value && value.length > 0 ? JSON.stringify(value) : null);
    }
  },
  OverallCreationTimestamp: {
    type: DataTypes.DATE,
    allowNull: false
  },
  OverallStatus: {
    type: DataTypes.STRING,
    allowNull: false,
  },
  Artifacts: {
    type: DataTypes.TEXT,
    allowNull: true,
    get() {
      const rawValue = this.getDataValue('Artifacts');
      return rawValue ? JSON.parse(rawValue) : [];
    },
    set(value) {
      this.setDataValue('Artifacts', value ? JSON.stringify(value) : null);
    }
  }
}, {
  tableName: 'TestsRuns',
  timestamps: false
});

const Test = sequelize.define('Test', {
  Id: {
    type: DataTypes.INTEGER,
    primaryKey: true,
    autoIncrement: true,
    allowNull: false
  },
  // A test is identified by RepositoryName + Path; a child test (ParentTestId set) by ParentTestId + Name.
  // Both are enforced by unique indexes created in a migration - see tests-identity.js.
  RepositoryName: {
    type: DataTypes.STRING,
    allowNull: true
  },
  // Not used any more. A test used to belong to the suite it was first scheduled with; rows created
  // since tests are identified across suites have NULL here. The suite of a result is its run's.
  SuiteName: {
    type: DataTypes.STRING,
    allowNull: true
  },
  Path: {
    type: DataTypes.STRING,
    allowNull: true
  },
  Name: {
    type: DataTypes.STRING,
    allowNull: false
  },
  Owner: {
    type: DataTypes.STRING,
    allowNull: true
  },
  ParentTestId: {
    type: DataTypes.INTEGER,
    allowNull: true,
    defaultValue: null
  },
  Type: {
    type: DataTypes.STRING,
    allowNull: false,
    defaultValue: 'native'
  },
  CreationTimestamp: {
    type: DataTypes.DATE,
    allowNull: false
  }
}, {
  tableName: 'Tests',
  timestamps: false
});

const TestResult = sequelize.define('TestResult', {
  Id: {
    type: DataTypes.INTEGER,
    primaryKey: true,
    autoIncrement: true,
    allowNull: false
  },
  TestRunId: {
    type: DataTypes.INTEGER,
    foreignKey: true,
    allowNull: false,
    references: {
      model: 'TestsRuns',
      key: 'Id'
    }
  },
  TestId: {
    type: DataTypes.INTEGER,
    foreignKey: true,
    allowNull: false,
    references: {
      model: 'Tests',
      key: 'Id'
    }
  },
  Status: {
    type: DataTypes.STRING,
    allowNull: false
  },
  ExecutionStartTimestamp: {
    type: DataTypes.DATE,
    allowNull: true
  },
  ExecutionEndTimestamp: {
    type: DataTypes.DATE,
    allowNull: true
  },
  ExecutionOutput: {
    type: DataTypes.TEXT('long'),
    allowNull: true
  },
  // One-line explanation of Status, shown on hover ("Test path does not exist", "Pre-step 2 of 3 failed").
  // NULL when the status needs none. The full story is in ExecutionOutput.
  StatusReason: {
    type: DataTypes.STRING(1000),
    allowNull: true
  },
  // Host that executed the test. NULL until an executor takes it.
  Hostname: {
    type: DataTypes.STRING,
    allowNull: true
  },
  // What went wrong, as one value: two results that failed in the same way have the same hash (see
  // failure-hash.js). NULL for a result that did not fail, and for one that ended before hashes existed.
  FailureHash: {
    type: DataTypes.STRING(64),
    allowNull: true
  }
}, {
  tableName: 'TestsResults',
  timestamps: false
});

TestRun.hasMany(TestResult, { foreignKey: 'TestRunId', as: 'TestResults' });
TestResult.belongsTo(TestRun, { foreignKey: 'TestRunId', as: 'TestRun' });

Test.hasMany(TestResult, { foreignKey: 'TestId', as: 'TestResults' });
TestResult.belongsTo(Test, { foreignKey: 'TestId', as: 'Test' });

// A tag somebody put on a test in the web ("smoke", "flaky"); suites select tests by them.
// One row per tag on a test. Tags belong to tests of a repository, not to child tests, and not to a
// branch: a test carries the same tags wherever it runs. See tests-tags.js.
const TestTag = sequelize.define('TestTag', {
  Id: {
    type: DataTypes.INTEGER,
    primaryKey: true,
    autoIncrement: true,
    allowNull: false
  },
  TestId: {
    type: DataTypes.INTEGER,
    allowNull: false,
    references: {
      model: 'Tests',
      key: 'Id'
    },
    onDelete: 'CASCADE'
  },
  // Lower case; what a tag may look like is decided in tests-tags.js.
  Tag: {
    type: DataTypes.STRING(40),
    allowNull: false
  },
  // User name of whoever added the tag.
  CreatedBy: {
    type: DataTypes.STRING,
    allowNull: true
  },
  CreationTimestamp: {
    type: DataTypes.DATE,
    allowNull: false
  }
}, {
  tableName: 'TestTags',
  timestamps: false,
  indexes: [
    // The same names as in the migration that creates the table on an existing database.
    { name: 'UX_TestTags_TestId_Tag', unique: true, fields: ['TestId', 'Tag'] },
    { name: 'IX_TestTags_Tag', fields: ['Tag'] }
  ]
});

Test.hasMany(TestTag, { foreignKey: 'TestId', as: 'Tags', onDelete: 'CASCADE' });
TestTag.belongsTo(Test, { foreignKey: 'TestId', as: 'Test' });

// A suite defined in the web: a name for "these tests of this repository", given as rules rather than as
// a list (see suite-rules.js). What a run is scheduled with by SuiteName.
const Suite = sequelize.define('Suite', {
  Id: {
    type: DataTypes.INTEGER,
    primaryKey: true,
    autoIncrement: true,
    allowNull: false
  },
  RepositoryName: {
    type: DataTypes.STRING,
    allowNull: false
  },
  // 'tests' or 'benchmarks'; never mixed in one suite.
  Kind: {
    type: DataTypes.STRING(16),
    allowNull: false,
    defaultValue: 'tests'
  },
  // Unique per repository and kind among suites that are not deleted.
  Name: {
    type: DataTypes.STRING(100),
    allowNull: false
  },
  Description: {
    type: DataTypes.STRING(1000),
    allowNull: true
  },
  // [{ type: 'ALL' | 'PATH+' | 'PATH-' | 'TAG+' | 'TAG-', value }], stored as JSON.
  Rules: {
    type: DataTypes.TEXT,
    allowNull: false,
    get() {
      const rawValue = this.getDataValue('Rules');
      return rawValue ? JSON.parse(rawValue) : [];
    },
    set(value) {
      this.setDataValue('Rules', JSON.stringify(value || []));
    }
  },
  // Whether a host may execute several tests of the suite at the same time (see parallel-tests.js). Only
  // the author of the tests knows whether they can share a machine, so it is said per suite; a benchmarks
  // suite never is - a benchmark measures the machine it has to itself.
  Parallel: {
    type: DataTypes.BOOLEAN,
    allowNull: false,
    defaultValue: false
  },
  // 'single' or 'client-server': whether the tests of the suite need servers installed on another grid
  // before they run (see run-preparations.js). Always 'single' for a benchmarks suite.
  Topology: {
    type: DataTypes.STRING(16),
    allowNull: false,
    defaultValue: 'single'
  },
  // A deleted suite is hidden, not removed: runs made with it keep pointing at it.
  IsDeleted: {
    type: DataTypes.BOOLEAN,
    allowNull: false,
    defaultValue: false
  },
  CreatedBy: {
    type: DataTypes.STRING,
    allowNull: true
  },
  CreationTimestamp: {
    type: DataTypes.DATE,
    allowNull: false
  },
  UpdatedBy: {
    type: DataTypes.STRING,
    allowNull: true
  },
  UpdateTimestamp: {
    type: DataTypes.DATE,
    allowNull: false
  }
}, {
  tableName: 'Suites',
  timestamps: false,
  indexes: [
    // The same name as in the migration that creates the table on an existing database.
    { name: 'UX_Suites_RepositoryName_Kind_Name', unique: true, fields: ['RepositoryName', 'Kind', 'Name'], where: { IsDeleted: false } }
  ]
});

// A group: several suites that are run together, each on the grid that executes it.
const Group = sequelize.define('Group', {
  Id: {
    type: DataTypes.INTEGER,
    primaryKey: true,
    autoIncrement: true,
    allowNull: false
  },
  // Unique among groups that are not deleted.
  Name: {
    type: DataTypes.STRING(100),
    allowNull: false
  },
  Description: {
    type: DataTypes.STRING(1000),
    allowNull: true
  },
  // [{ SuiteId, GridName }], stored as JSON. A grid is referenced by name: its row is removed when its
  // last host unregisters and comes back with another id.
  Entries: {
    type: DataTypes.TEXT,
    allowNull: false,
    get() {
      const rawValue = this.getDataValue('Entries');
      return rawValue ? JSON.parse(rawValue) : [];
    },
    set(value) {
      this.setDataValue('Entries', JSON.stringify(value || []));
    }
  },
  // A deleted group is hidden, not removed: its runs keep pointing at it.
  IsDeleted: {
    type: DataTypes.BOOLEAN,
    allowNull: false,
    defaultValue: false
  },
  CreatedBy: {
    type: DataTypes.STRING,
    allowNull: true
  },
  CreationTimestamp: {
    type: DataTypes.DATE,
    allowNull: false
  },
  UpdatedBy: {
    type: DataTypes.STRING,
    allowNull: true
  },
  UpdateTimestamp: {
    type: DataTypes.DATE,
    allowNull: false
  }
}, {
  tableName: 'Groups',
  timestamps: false,
  indexes: [
    // The same name as in the migration that creates the table on an existing database.
    { name: 'UX_Groups_Name', unique: true, fields: ['Name'], where: { IsDeleted: false } }
  ]
});

// One run of a group: what ties the runs of its suites together (TestsRuns.GroupRunId and
// BenchmarksRuns.GroupRunId), with one status and one notification for all of them.
const GroupRun = sequelize.define('GroupRun', {
  Id: {
    type: DataTypes.INTEGER,
    primaryKey: true,
    autoIncrement: true,
    allowNull: false
  },
  // Deliberately not a foreign key; GroupName keeps the name the group had at that moment.
  GroupId: {
    type: DataTypes.INTEGER,
    allowNull: true
  },
  GroupName: {
    type: DataTypes.STRING(100),
    allowNull: false
  },
  Name: {
    type: DataTypes.STRING,
    allowNull: false
  },
  // Ids of the builds every run of the group run installs, as JSON.
  Artifacts: {
    type: DataTypes.TEXT,
    allowNull: true,
    get() {
      const rawValue = this.getDataValue('Artifacts');
      return rawValue ? JSON.parse(rawValue) : [];
    },
    set(value) {
      this.setDataValue('Artifacts', value ? JSON.stringify(value) : null);
    }
  },
  // Told once, when the last run of the group run has finished. The runs themselves carry no address.
  TeamsNotificationUrl: {
    type: DataTypes.STRING(1000),
    allowNull: true
  },
  // 'queued', 'running', 'passed', 'failed' or 'canceled' - derived from the runs (see group-runs.js).
  OverallStatus: {
    type: DataTypes.STRING,
    allowNull: false
  },
  OverallCreationTimestamp: {
    type: DataTypes.DATE,
    allowNull: false
  },
  // When the last run finished, or the group run was cancelled; NULL while it is under way.
  OverallEndTimestamp: {
    type: DataTypes.DATE,
    allowNull: true
  },
  // A hidden group run is left out of the list of group runs unless hidden ones are asked for. Hiding it
  // hides its runs in their lists too (see runs-router.js).
  Hidden: {
    type: DataTypes.BOOLEAN,
    allowNull: false,
    defaultValue: false
  }
}, {
  tableName: 'GroupRuns',
  timestamps: false
});

// What one host has to do before the tests of a client-server run may start: install the builds of its
// role. One row per host that takes part in the run (see run-preparations.js).
const RunPreparation = sequelize.define('RunPreparation', {
  Id: {
    type: DataTypes.INTEGER,
    primaryKey: true,
    autoIncrement: true,
    allowNull: false
  },
  TestRunId: {
    type: DataTypes.INTEGER,
    allowNull: false,
    references: {
      model: 'TestsRuns',
      key: 'Id'
    },
    onDelete: 'CASCADE'
  },
  // 'server' or 'client'.
  Role: {
    type: DataTypes.STRING(16),
    allowNull: false
  },
  // The host by name, like everything that outlives a host's registration.
  Hostname: {
    type: DataTypes.STRING,
    allowNull: false
  },
  GridName: {
    type: DataTypes.STRING,
    allowNull: false
  },
  // queued, installing, ready, failed, released or canceled.
  Status: {
    type: DataTypes.STRING(16),
    allowNull: false
  },
  // Why it failed, in one line.
  StatusReason: {
    type: DataTypes.STRING(1000),
    allowNull: true
  },
  CreationTimestamp: {
    type: DataTypes.DATE,
    allowNull: false
  },
  // When the host started installing, and when it finished - or was released or cancelled.
  StartTimestamp: {
    type: DataTypes.DATE,
    allowNull: true
  },
  EndTimestamp: {
    type: DataTypes.DATE,
    allowNull: true
  }
}, {
  tableName: 'RunPreparations',
  timestamps: false,
  indexes: [
    // The same name as in the migration that creates the table on an existing database.
    { name: 'IX_RunPreparations_TestRunId', fields: ['TestRunId'] }
  ]
});

TestRun.hasMany(RunPreparation, { foreignKey: 'TestRunId', as: 'Preparations', onDelete: 'CASCADE' });
RunPreparation.belongsTo(TestRun, { foreignKey: 'TestRunId', as: 'TestRun' });

const Repository = sequelize.define('Repository', {
  Id: {
    type: DataTypes.INTEGER,
    primaryKey: true,
    autoIncrement: true,
    allowNull: false
  },
  Name: {
    type: DataTypes.STRING,
    allowNull: false,
    unique: true
  },
  Url: {
    type: DataTypes.STRING,
    allowNull: false,
    unique: true
  },
  User: {
    type: DataTypes.STRING,
    allowNull: false
  },
  Token: {
    type: DataTypes.STRING,
    allowNull: false
  },
  IsActive: {
    type: DataTypes.BOOLEAN,
    allowNull: false
  }
}, {
  tableName: 'Repositories',
  timestamps: false
});

const TestResultDiff = sequelize.define('TestResultDiff', {
  Id: {
    type: DataTypes.INTEGER,
    primaryKey: true,
    autoIncrement: true,
    allowNull: false
  },
  TestResultId: {
    type: DataTypes.INTEGER,
    foreignKey: true,
    allowNull: false,
    references: {
      model: 'TestsResults',
      key: 'Id'
    }
  },
  Name: {
    type: DataTypes.STRING,
    allowNull: false
  },
  Status: {
    type: DataTypes.STRING,
    allowNull: false
  },
  Report: {
    type: DataTypes.TEXT('long'),
    allowNull: true
  },
  // Hash of the report, taken when it is uploaded; part of the failure hash of the result (see
  // failure-hash.js). NULL for a comparison without a report.
  ReportHash: {
    type: DataTypes.STRING(64),
    allowNull: true
  }
}, {
  tableName: 'TestsResultsDiffs',
  timestamps: false
});

TestResult.hasMany(TestResultDiff, { foreignKey: 'TestResultId', as: 'TestsResultsDiffs' });
TestResultDiff.belongsTo(TestResult, { foreignKey: 'TestResultId', as: 'TestResult' });

const TestResultsTempDirArchive = sequelize.define('TestResultsTempDirArchive', {
  Id: {
    type: DataTypes.INTEGER,
    primaryKey: true,
    autoIncrement: true,
    allowNull: false
  },
  TestResultId: {
    type: DataTypes.INTEGER,
    foreignKey: true,
    allowNull: false,
    references: {
      model: 'TestsResults',
      key: 'Id'
    }
  },
  ArchivePath: {
    type: DataTypes.STRING,
    allowNull: false
  }
}, {
  tableName: 'TestResultsTempDirArchives',
  timestamps: false
});

TestResult.hasOne(TestResultsTempDirArchive, { foreignKey: 'TestResultId', as: 'TestResultsTempDirArchive' });
TestResultsTempDirArchive.belongsTo(TestResult, { foreignKey: 'TestResultId', as: 'TestResult' });

const BenchmarksRun = sequelize.define('BenchmarksRun', {
  Id: {
    type: DataTypes.INTEGER,
    primaryKey: true,
    autoIncrement: true,
    allowNull: false
  },
  RepositoryName: {
    type: DataTypes.STRING,
    allowNull: true
  },
  SuiteName: {
    type: DataTypes.STRING,
    allowNull: true
  },
  // The suite the run was scheduled with, when that suite is defined in the web (Suites, kind
  // 'benchmarks'); NULL for a suite that still lives in benchmarks.testfarm. Not a foreign key, like
  // TestsRuns.SuiteId.
  SuiteId: {
    type: DataTypes.INTEGER,
    allowNull: true
  },
  // The group run the run is part of; NULL for a run scheduled on its own. Not a foreign key, like
  // TestsRuns.GroupRunId.
  GroupRunId: {
    type: DataTypes.INTEGER,
    allowNull: true
  },
  // 'normal' or 'high', as for a tests run (see run-priority.js).
  Priority: {
    type: DataTypes.STRING(16),
    allowNull: false,
    defaultValue: 'normal'
  },
  Name: {
    type: DataTypes.STRING,
    allowNull: false
  },
  GridName: {
    type: DataTypes.STRING,
    allowNull: true
  },
  TeamsNotificationUrl: {
    type: DataTypes.STRING,
    allowNull: true
  },
  // Left out of the list of runs unless hidden ones are asked for, as for a tests run.
  Hidden: {
    type: DataTypes.BOOLEAN,
    allowNull: false,
    defaultValue: false
  },
  OverallCreationTimestamp: {
    type: DataTypes.DATE,
    allowNull: false
  },
  OverallStatus: {
    type: DataTypes.STRING,
    allowNull: false,
  },
  Artifacts: {
    type: DataTypes.TEXT,
    allowNull: true,
    get() {
      const rawValue = this.getDataValue('Artifacts');
      return rawValue ? JSON.parse(rawValue) : [];
    },
    set(value) {
      this.setDataValue('Artifacts', value ? JSON.stringify(value) : null);
    }
  }
}, {
  tableName: 'BenchmarksRuns',
  timestamps: false
});

// A benchmark is identified by RepositoryName + Path (see benchmarks-identity.js); the database enforces it
// with a unique index created by a migration.
const Benchmark = sequelize.define('Benchmark', {
  Id: {
    type: DataTypes.INTEGER,
    primaryKey: true,
    autoIncrement: true,
    allowNull: false
  },
  RepositoryName: {
    type: DataTypes.STRING,
    allowNull: true
  },
  // A leftover of the time a benchmark was identified by its suite; no longer read or written.
  SuiteName: {
    type: DataTypes.STRING,
    allowNull: true
  },
  Path: {
    type: DataTypes.STRING,
    allowNull: true
  },
  Name: {
    type: DataTypes.STRING,
    allowNull: false
  },
  Owner: {
    type: DataTypes.STRING,
    allowNull: true
  },
  CreationTimestamp: {
    type: DataTypes.DATE,
    allowNull: false
  }
}, {
  tableName: 'Benchmarks',
  timestamps: false
});

const BenchmarkResult = sequelize.define('BenchmarkResult', {
  Id: {
    type: DataTypes.INTEGER,
    primaryKey: true,
    autoIncrement: true,
    allowNull: false
  },
  BenchmarksRunId: {
    type: DataTypes.INTEGER,
    foreignKey: true,
    allowNull: false,
    references: {
      model: 'BenchmarksRuns',
      key: 'Id'
    }
  },
  BenchmarkId: {
    type: DataTypes.INTEGER,
    foreignKey: true,
    allowNull: false,
    references: {
      model: 'Benchmarks',
      key: 'Id'
    }
  },
  Status: {
    type: DataTypes.STRING,
    allowNull: false
  },
  ExecutionStartTimestamp: {
    type: DataTypes.DATE,
    allowNull: true
  },
  ExecutionEndTimestamp: {
    type: DataTypes.DATE,
    allowNull: true
  },
  Results: {
    type: DataTypes.TEXT('long'),
    allowNull: true
  }
}, {
  tableName: 'BenchmarksResults',
  timestamps: false
});

BenchmarksRun.hasMany(BenchmarkResult, { foreignKey: 'BenchmarksRunId', as: 'BenchmarkResult' });
BenchmarkResult.belongsTo(BenchmarksRun, { foreignKey: 'BenchmarksRunId', as: 'BenchmarksRun' });

Benchmark.hasMany(BenchmarkResult, { foreignKey: 'BenchmarkId', as: 'BenchmarkResult' });
BenchmarkResult.belongsTo(Benchmark, { foreignKey: 'BenchmarkId', as: 'Benchmark' });

// A version of a note somebody wrote on an artifact, a test or a test result (see notes.js). Rows are only
// ever added: the note of a subject is its newest row, the older ones are its history. An empty Text is a
// note that was cleared.
const Note = sequelize.define('Note', {
  Id: {
    type: DataTypes.INTEGER,
    primaryKey: true,
    autoIncrement: true,
    allowNull: false
  },
  // 'artifact', 'test' or 'test-result'.
  SubjectType: {
    type: DataTypes.STRING(20),
    allowNull: false
  },
  // Id of the artifact, test or test result. Deliberately not a foreign key: it points at three tables.
  SubjectId: {
    type: DataTypes.INTEGER,
    allowNull: false
  },
  Text: {
    type: DataTypes.TEXT,
    allowNull: false
  },
  // User name of whoever wrote this version.
  CreatedBy: {
    type: DataTypes.STRING,
    allowNull: true
  },
  CreationTimestamp: {
    type: DataTypes.DATE,
    allowNull: false
  }
}, {
  tableName: 'Notes',
  timestamps: false,
  indexes: [
    // The same name as in the migration that creates the table on an existing database.
    { name: 'IX_Notes_Subject', fields: ['SubjectType', 'SubjectId', 'Id'] }
  ]
});

// What is configured for a plugin (see work-item-plugins.js): one row per plugin.
const PluginSettings = sequelize.define('PluginSettings', {
  Id: {
    type: DataTypes.INTEGER,
    primaryKey: true,
    autoIncrement: true,
    allowNull: false
  },
  // The id the plugin gives itself ("azure-devops").
  PluginId: {
    type: DataTypes.STRING(40),
    allowNull: false,
    unique: true
  },
  // What the plugin is for; 'work-items' is the only kind there is.
  Kind: {
    type: DataTypes.STRING(20),
    allowNull: false
  },
  Enabled: {
    type: DataTypes.BOOLEAN,
    allowNull: false,
    defaultValue: false
  },
  // { <key of a setting>: <value> } as JSON. Secrets are sealed (see secret-box.js) and never leave the
  // backend.
  Settings: {
    type: DataTypes.TEXT,
    allowNull: true,
    get() {
      const rawValue = this.getDataValue('Settings');
      return rawValue ? JSON.parse(rawValue) : {};
    },
    set(value) {
      this.setDataValue('Settings', JSON.stringify(value || {}));
    }
  },
  UpdatedBy: {
    type: DataTypes.STRING,
    allowNull: true
  },
  UpdateTimestamp: {
    type: DataTypes.DATE,
    allowNull: false
  }
}, {
  tableName: 'PluginSettings',
  timestamps: false
});

// A work item of a tracker linked to a test (see work-items.js): "this test covers story 48213".
const TestWorkItem = sequelize.define('TestWorkItem', {
  Id: {
    type: DataTypes.INTEGER,
    primaryKey: true,
    autoIncrement: true,
    allowNull: false
  },
  TestId: {
    type: DataTypes.INTEGER,
    allowNull: false,
    references: {
      model: 'Tests',
      key: 'Id'
    },
    onDelete: 'CASCADE'
  },
  // The plugin of the tracker the item lives in.
  PluginId: {
    type: DataTypes.STRING(40),
    allowNull: false
  },
  // The item as its tracker names it (for Azure DevOps: the id of the work item).
  ItemKey: {
    type: DataTypes.STRING(100),
    allowNull: false
  },
  // The title the item had when it was last looked up; what a list shows without asking the tracker.
  Title: {
    type: DataTypes.STRING(400),
    allowNull: true
  },
  CreatedBy: {
    type: DataTypes.STRING,
    allowNull: true
  },
  CreationTimestamp: {
    type: DataTypes.DATE,
    allowNull: false
  }
}, {
  tableName: 'TestWorkItems',
  timestamps: false,
  indexes: [
    // The same name as in the migration that creates the table on an existing database.
    { name: 'UX_TestWorkItems_TestId_PluginId_ItemKey', unique: true, fields: ['TestId', 'PluginId', 'ItemKey'] }
  ]
});

Test.hasMany(TestWorkItem, { foreignKey: 'TestId', as: 'WorkItems', onDelete: 'CASCADE' });
TestWorkItem.belongsTo(Test, { foreignKey: 'TestId', as: 'Test' });

const User = sequelize.define('User', {
  Id: {
    type: DataTypes.INTEGER,
    primaryKey: true,
    autoIncrement: true,
    allowNull: false
  },
  Username: {
    type: DataTypes.STRING,
    allowNull: false,
    unique: true
  },
  Email: {
    type: DataTypes.STRING,
    allowNull: false,
    unique: true
  },
  PasswordHash: {
    type: DataTypes.STRING,
    allowNull: false
  },
  EmailConfirmed: {
    type: DataTypes.BOOLEAN,
    allowNull: false,
    defaultValue: false
  },
  EmailConfirmationToken: {
    type: DataTypes.STRING,
    allowNull: true
  },
  CreationTimestamp: {
    type: DataTypes.DATE,
    allowNull: false
  }
}, {
  tableName: 'Users',
  timestamps: false
});

User.prototype.validatePassword = async function(password) {
  return await bcrypt.compare(password, this.PasswordHash);
};

module.exports = {
  ArtifactDefinition,
  Artifact,
  Grid,
  Host,
  MicroJobsQueue,
  TestRun,
  Test,
  TestTag,
  Suite,
  Group,
  GroupRun,
  RunPreparation,
  TestResult,
  Repository,
  TestResultDiff,
  TestResultsTempDirArchive,
  BenchmarksRun,
  Benchmark,
  BenchmarkResult,
  Note,
  PluginSettings,
  TestWorkItem,
  User,
  sequelize
};