// Notes on artifacts, tests and test results (see notes.js).
//
// Reading is open, like the rest of what the pages read. Writing needs a login session: a note says who
// wrote it.

const express = require('express');
const router = express.Router();

const { requireSession } = require('./auth-session');
const { MAX_NOTE_LENGTH, NoteError, parseSubject, normalizeNoteText, noteHistoryOf, writeNote } = require('./notes');

function answerError(res, error, what) {
  if (error instanceof NoteError) {
    return res.status(error.notFound ? 404 : 400).json({ error: error.message });
  }
  console.error(what, error);
  res.status(500).json({ error: 'Internal Server Error', details: error.message });
}

// GET /note-history?type=artifact|test|test-result&id=<id>
//
// Every version of the note of one subject, the newest first: { note, history, maxLength }. `note` is the
// current one, or null when the subject has none (never written, or cleared).
router.get('/note-history', async (req, res) => {
  try {
    const { subjectType, subjectId } = parseSubject(req.query.type, req.query.id);
    const history = await noteHistoryOf(subjectType, subjectId);

    res.status(200).json({
      note: history.length > 0 && history[0].Text !== '' ? history[0] : null,
      history,
      maxLength: MAX_NOTE_LENGTH
    });
  } catch (error) {
    answerError(res, error, 'Error fetching the history of a note:');
  }
});

// PUT /note  { SubjectType, SubjectId, Text }
//
// Writes the note: the text becomes its newest version; an empty text clears it. Answers as
// /note-history does, with the state after the change.
router.put('/note', requireSession, async (req, res) => {
  try {
    const body = req.body || {};
    const { subjectType, subjectId } = parseSubject(body.SubjectType, body.SubjectId);
    const text = normalizeNoteText(body.Text, subjectType);

    const { note, history } = await writeNote(subjectType, subjectId, text, req.user.username);

    res.status(200).json({ note, history, maxLength: MAX_NOTE_LENGTH });
  } catch (error) {
    answerError(res, error, 'Error writing a note:');
  }
});

module.exports = router;
