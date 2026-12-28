import { Injectable } from '@angular/core';
import { HttpClient } from '@angular/common/http';
import { environment } from 'src/environments/environment';
import { NoteHistoryResponse, NoteSubjectType } from '../models/note';

@Injectable({
    providedIn: 'root'
  })
export class NotesApiHttpClientService {
    constructor(private http: HttpClient) { }

    /** The note of a subject with every version it had, the newest first. */
    getNoteHistory(type: NoteSubjectType, id: number) {
      return this.http.get<NoteHistoryResponse>(`${environment.baseApiUrl}/note-history`, {
        params: { type, id: String(id) }
      });
    }

    /**
     * Writes the note of a subject; an empty text clears it. The backend only accepts this from a
     * logged-in user, so the session cookie has to travel with the request.
     */
    writeNote(type: NoteSubjectType, id: number, text: string) {
      return this.http.put<NoteHistoryResponse>(`${environment.baseApiUrl}/note`,
        { SubjectType: type, SubjectId: id, Text: text }, { withCredentials: true });
    }
}
