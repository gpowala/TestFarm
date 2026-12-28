import { Injectable } from '@angular/core';
import { HttpClient } from '@angular/common/http';
import { environment } from 'src/environments/environment';
import {
  Group, GroupDraft, GroupListEntry, GroupRunDetails, GroupRunListEntry, ScheduleGroupRunRequest, ScheduleGroupRunResponse
} from '../models/group';

/**
 * Groups and their runs. Reading is open; defining, changing and deleting a group is only accepted from a
 * logged-in user, so those requests carry the session cookie (withCredentials). Running and cancelling a
 * group run are open, like running and cancelling a single run.
 */
@Injectable({
    providedIn: 'root'
  })
export class GroupsApiHttpClientService {
    constructor(private http: HttpClient) { }

    getGroups() {
      return this.http.get<GroupListEntry[]>(`${environment.baseApiUrl}/groups`);
    }

    getGroup(groupId: number) {
      return this.http.get<Group>(`${environment.baseApiUrl}/groups/${groupId}`);
    }

    createGroup(draft: GroupDraft) {
      return this.http.post<Group>(`${environment.baseApiUrl}/groups`, draft, { withCredentials: true });
    }

    updateGroup(groupId: number, draft: GroupDraft) {
      return this.http.put<Group>(`${environment.baseApiUrl}/groups/${groupId}`, draft, { withCredentials: true });
    }

    deleteGroup(groupId: number) {
      return this.http.delete<{ message: string }>(`${environment.baseApiUrl}/groups/${groupId}`, { withCredentials: true });
    }

    /**
     * Runs a group: one run per suite, tied together in a group run. Refused as a whole, with the reason per
     * suite in `problems`, when any of its suites can not be run.
     */
    scheduleGroupRun(request: ScheduleGroupRunRequest) {
      return this.http.post<ScheduleGroupRunResponse>(`${environment.baseApiUrl}/schedule-group-run`, request);
    }

    /**
     * Group runs, newest first, each with the runs it consists of. Filtered like the lists of runs: scheduled
     * within the last `timespanHours` (-1: any time), with the given status ('all': any). Hidden group runs
     * are left out unless `showHidden` asks for them.
     */
    getGroupRuns(timespanHours = -1, result = 'all', limit = 50, groupId?: number | null, showHidden = false) {
      const params: { [key: string]: string } = { timespan: String(timespanHours), result, limit: String(limit), showHidden: String(showHidden) };
      if (groupId) {
        params['group'] = String(groupId);
      }
      return this.http.get<GroupRunListEntry[]>(`${environment.baseApiUrl}/group-runs`, { params });
    }

    getGroupRunDetails(groupRunId: number) {
      return this.http.get<GroupRunDetails>(`${environment.baseApiUrl}/group-run-details/${groupRunId}`);
    }

    cancelGroupRun(groupRunId: number) {
      return this.http.get<{ message: string; canceledRuns: number }>(`${environment.baseApiUrl}/cancel-group-run/${groupRunId}`);
    }
}
