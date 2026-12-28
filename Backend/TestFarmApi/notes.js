// Notes people write in the web on an artifact, a test or a test result: "known issue, see 4812",
// "flaky on the ARM hosts", "do not use this build - the installer is broken".
//
//   - One note per subject. What is kept is every version of it (the table Notes is append-only): the
//     note of a subject is its newest version, the history of the note is all of them. Nothing is ever
//     updated or deleted, so the history can not be lost by a bug in an edit.
//   - Clearing a note is a version too - one with an empty text - so the history says who removed it.
//   - A subject is named by its kind and its id (SubjectType + SubjectId). There is no foreign key: three
//     tables are pointed at, and a note outlives nothing - a subject that is gone is never asked for.
//
// The note on a test is called its description everywhere people see it: it says what the test is, where
// the note on a result or a build says what happened to it. It is the same thing underneath - one text per
// subject, every version kept - so only the words differ (nounOf).
//
// Lists (the results of a run, the artifacts of a definition, the history of a test) carry the current
// note of each row, read with one query per page of ids (currentNotesOf); the history of one note is
// read when its dialog opens.

const { sequelize, Note, Artifact, Test, TestResult } = require('./database');

const NOTE_SUBJECT_ARTIFACT = 'artifact';
const NOTE_SUBJECT_TEST = 'test';
const NOTE_SUBJECT_TEST_RESULT = 'test-result';

// The kinds of subject and where each lives.
const SUBJECT_MODELS = {
  [NOTE_SUBJECT_ARTIFACT]: Artifact,
  [NOTE_SUBJECT_TEST]: Test,
  [NOTE_SUBJECT_TEST_RESULT]: TestResult
};

const MAX_NOTE_LENGTH = 4000;

// What the text on a subject of a kind is called in messages people read.
function nounOf(subjectType) {
  return subjectType === NOTE_SUBJECT_TEST ? 'description' : 'note';
}

// Ids per query: SQL Server accepts at most 2100 parameters in one statement.
const ID_CHUNK = 1000;

// Raised for input the caller can fix; the router translates it to HTTP 400 (or 404 with `notFound`).
class NoteError extends Error {
  constructor(message, { notFound = false } = {}) {
    super(message);
    this.notFound = notFound;
  }
}

function parseSubject(type, id) {
  const subjectType = typeof type === 'string' ? type.trim().toLowerCase() : '';
  if (!Object.prototype.hasOwnProperty.call(SUBJECT_MODELS, subjectType)) {
    throw new NoteError(`A note goes on one of: ${Object.keys(SUBJECT_MODELS).join(', ')}.`);
  }

  const subjectId = Number(id);
  if (!Number.isInteger(subjectId) || subjectId <= 0) {
    throw new NoteError('The id of what the note is on is required.');
  }

  return { subjectType, subjectId };
}

// The text as it is stored: line ends as LF, no blank ends. An empty text means "no note". `subjectType`
// only chooses the word used in a message.
function normalizeNoteText(value, subjectType) {
  const noun = nounOf(subjectType);

  if (value === undefined || value === null) {
    return '';
  }
  if (typeof value !== 'string') {
    throw new NoteError(`The text of a ${noun} must be text.`);
  }

  const text = value.replace(/\r\n?/g, '\n').trim();
  if (text.length > MAX_NOTE_LENGTH) {
    throw new NoteError(`A ${noun} can be at most ${MAX_NOTE_LENGTH} characters long; this one has ${text.length}.`);
  }

  return text;
}

function formatVersion(row) {
  return {
    Id: row.Id,
    Text: row.Text,
    CreatedBy: row.CreatedBy,
    CreationTimestamp: row.CreationTimestamp
  };
}

// The current note of each of the given subjects of one kind, as a Map from subject id to
// { Id, Text, CreatedBy, CreationTimestamp }. A subject without a note - never written, or cleared - is
// not in the map.
async function currentNotesOf(subjectType, subjectIds) {
  const notes = new Map();
  const ids = [...new Set(subjectIds.filter(id => id !== null && id !== undefined))];

  for (let i = 0; i < ids.length; i += ID_CHUNK) {
    const chunk = ids.slice(i, i + ID_CHUNK);

    // The newest version of each subject is the one with the highest id; fetch only those.
    const newest = await Note.findAll({
      attributes: ['SubjectId', [sequelize.fn('MAX', sequelize.col('Id')), 'LastId']],
      where: { SubjectType: subjectType, SubjectId: chunk },
      group: ['SubjectId'],
      raw: true
    });

    const lastIds = newest.map(row => row.LastId);
    if (lastIds.length === 0) {
      continue;
    }

    const rows = await Note.findAll({ where: { Id: lastIds }, raw: true });
    for (const row of rows) {
      // An empty newest version is a note that was cleared.
      if (row.Text !== '') {
        notes.set(row.SubjectId, formatVersion(row));
      }
    }
  }

  return notes;
}

// Artifacts as they are sent, each with its note (`Note`, null when it has none).
async function withArtifactNotes(artifacts) {
  const notes = await currentNotesOf(NOTE_SUBJECT_ARTIFACT, artifacts.map(artifact => artifact.Id));
  return artifacts.map(artifact => ({ ...(typeof artifact.toJSON === 'function' ? artifact.toJSON() : artifact), Note: notes.get(artifact.Id) || null }));
}

// Every version of the note of one subject, the newest first. Empty for a subject that never had one.
async function noteHistoryOf(subjectType, subjectId) {
  const rows = await Note.findAll({
    where: { SubjectType: subjectType, SubjectId: subjectId },
    order: [['Id', 'DESC']],
    raw: true
  });

  return rows.map(formatVersion);
}

// Writes the note of a subject: a new version with the given text, by the given user. Writing the text
// the note already has adds nothing. Returns { note, history } as they are afterwards (note is null when
// the subject has none).
async function writeNote(subjectType, subjectId, text, username) {
  const model = SUBJECT_MODELS[subjectType];
  const subject = await model.findByPk(subjectId, { attributes: ['Id'] });
  if (!subject) {
    throw new NoteError(`What the ${nounOf(subjectType)} is on does not exist.`, { notFound: true });
  }

  const history = await noteHistoryOf(subjectType, subjectId);
  const currentText = history.length > 0 ? history[0].Text : '';

  if (text !== currentText) {
    const version = await Note.create({
      SubjectType: subjectType,
      SubjectId: subjectId,
      Text: text,
      CreatedBy: username || null,
      CreationTimestamp: new Date()
    });
    history.unshift(formatVersion(version));
  }

  return {
    note: history.length > 0 && history[0].Text !== '' ? history[0] : null,
    history
  };
}

module.exports = {
  NOTE_SUBJECT_ARTIFACT,
  NOTE_SUBJECT_TEST,
  NOTE_SUBJECT_TEST_RESULT,
  MAX_NOTE_LENGTH,
  NoteError,
  nounOf,
  parseSubject,
  normalizeNoteText,
  currentNotesOf,
  withArtifactNotes,
  noteHistoryOf,
  writeNote
};
