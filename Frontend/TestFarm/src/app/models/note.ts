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

/**
 * The words the mark and the dialog use for the text on one kind of subject.
 *
 * The text on a build and on a result is a note: it says what happened ("installer broken", "failed
 * because the share was full"). The text on a test is its description: it says what the test is. Both
 * are the same thing underneath - one text, every version kept, the same mark and the same dialog - so
 * the difference is only these words and the icon.
 */
export interface NoteWording {
  /** Icon of the mark and of the dialog's heading. */
  icon: string;
  /** Heading of the dialog, for a subject called `title`. */
  heading: (title: string) => string;
  /** What the mark says to a screen reader when there is a text, and as a tooltip when there is none. */
  markWith: string;
  markWithout: string;
  /** Label and placeholder of the text field. */
  fieldLabel: string;
  placeholder: string;
  /** Whom the text is for: said under the field, so nobody writes in the wrong place. */
  scope: string;
  /** The history when nothing was ever written, and a version that removed the text. */
  never: string;
  cleared: string;
  save: string;
  clear: string;
  saveError: string;
  historyError: string;
}

export const NOTE_WORDING: Record<NoteSubjectType, NoteWording> = {
  'artifact': {
    icon: 'note',
    heading: title => `Note on ${title}`,
    markWith: 'Note on this artifact',
    markWithout: 'Add a note to this artifact',
    fieldLabel: 'Note on this artifact',
    placeholder: 'What should the next person know?',
    scope: 'Shown with this build wherever it is listed: on the artifacts page and in the details of every run that installs it.',
    never: 'Nobody has written a note on this artifact yet.',
    cleared: 'Cleared the note.',
    save: 'Save note',
    clear: 'Clear note',
    saveError: 'The note could not be saved.',
    historyError: 'The history of this note could not be read.'
  },
  'test': {
    icon: 'description',
    heading: title => `Description of ${title}`,
    markWith: 'Description of this test',
    markWithout: 'Describe this test',
    fieldLabel: 'Description of this test',
    placeholder: 'What does this test check, and what should somebody know before touching it?',
    scope: 'Shown with this test in every run, in its history and in the tests of its repository.',
    never: 'Nobody has described this test yet.',
    cleared: 'Cleared the description.',
    save: 'Save description',
    clear: 'Clear description',
    saveError: 'The description could not be saved.',
    historyError: 'The history of this description could not be read.'
  },
  'test-result': {
    icon: 'note',
    heading: title => `Note on ${title}`,
    markWith: 'Note on this result',
    markWithout: 'Add a note to this result',
    fieldLabel: 'Note on this result',
    placeholder: 'What should the next person know?',
    scope: 'About this one result: shown in its run and at this entry of the test\u2019s history.',
    never: 'Nobody has written a note on this result yet.',
    cleared: 'Cleared the note.',
    save: 'Save note',
    clear: 'Clear note',
    saveError: 'The note could not be saved.',
    historyError: 'The history of this note could not be read.'
  }
};
