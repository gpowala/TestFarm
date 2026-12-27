/** What a note can be written on. */
export type NoteSubjectType = 'artifact' | 'test' | 'test-result';

/** A note as it stands, which is also one version of it in its history. */
export interface Note {
  Id: number;
  /** Empty in a version that cleared the note. */
  Text: string;
  /** User name of whoever wrote this version. */
  CreatedBy: string | null;
  CreationTimestamp: string;
}

/** The note of one subject with every version it had, the newest first. */
export interface NoteHistoryResponse {
  /** The current note; null when the subject has none. */
  note: Note | null;
  history: Note[];
  maxLength: number;
}

/** What the note dialog is opened for. */
export interface NoteSubject {
  type: NoteSubjectType;
  id: number;
  /** What the subject is called: the name of the test, of the build. */
  title: string;
  /** Where it belongs: the path of the test, the run of the result. */
  detail?: string | null;
}

/** How each kind of subject is called in a sentence. */
export const NOTE_SUBJECT_WORDS: Record<NoteSubjectType, string> = {
  'artifact': 'artifact',
  'test': 'test',
  'test-result': 'result'
};

/** Whom a note of each kind is for: said under the text field, so nobody writes in the wrong place. */
export const NOTE_SUBJECT_SCOPES: Record<NoteSubjectType, string> = {
  'artifact': 'Shown with this build wherever it is listed: on the artifacts page and in the details of every run that installs it.',
  'test': 'Shown with this test in every run, in its history and in the tests of its repository.',
  'test-result': 'About this one result: shown in its run and at this entry of the test\u2019s history.'
};
