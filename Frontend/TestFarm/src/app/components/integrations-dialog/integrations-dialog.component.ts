import { Component, EventEmitter, HostListener, OnDestroy, OnInit, Output } from '@angular/core';
import { Subscription } from 'rxjs';
import { Integration, IntegrationSetting } from '../../models/work-item';
import { WorkItemsApiHttpClientService } from '../../services/work-items-api-http-cient-service';

/** An integration as the dialog edits it: what is stored, and what the form holds. */
interface IntegrationForm {
  plugin: Integration;
  enabled: boolean;
  /** The values in the fields, by the key of the setting. A secret starts empty: the form never has it. */
  values: Record<string, string>;
  saving: boolean;
  testing: boolean;
  /** What the last save or test said. */
  message: string;
  messageKind: 'success' | 'error' | '';
}

/**
 * Integrations: the systems TestFarm is connected to - for now work item trackers, which tests are
 * linked to.
 *
 * Each integration is a plugin of the backend. The dialog knows none of them: a plugin says what it needs
 * to be told (an address, a token) and the form is drawn from that, so a new plugin shows up here without
 * a change to the web.
 *
 * A secret is write-only. The field of one that is stored is empty and says so; leaving it empty keeps
 * it. "Test connection" tries the values as they are in the form, before anything is saved.
 */
@Component({
  selector: 'app-integrations-dialog',
  templateUrl: './integrations-dialog.component.html',
  styleUrls: ['./integrations-dialog.component.css']
})
export class IntegrationsDialogComponent implements OnInit, OnDestroy {
  @Output() closed = new EventEmitter<void>();

  loading = true;
  error = '';
  secretsEncrypted = false;
  forms: IntegrationForm[] = [];

  private subscriptions = new Subscription();

  constructor(private workItemsApi: WorkItemsApiHttpClientService) {}

  ngOnInit(): void {
    this.subscriptions.add(this.workItemsApi.getIntegrations().subscribe({
      next: response => {
        this.loading = false;
        this.secretsEncrypted = response.secretsEncrypted;
        this.forms = response.plugins.map(plugin => this.formOf(plugin));
      },
      error: error => {
        console.error('Error fetching integrations:', error);
        this.loading = false;
        this.error = this.messageOf(error, 'The integrations could not be read.');
      }
    }));
  }

  ngOnDestroy(): void {
    this.subscriptions.unsubscribe();
  }

  private formOf(plugin: Integration): IntegrationForm {
    const values: Record<string, string> = {};
    for (const setting of plugin.settings) {
      values[setting.key] = setting.type === 'secret' ? '' : (setting.value || '');
    }

    return { plugin, enabled: plugin.enabled, values, saving: false, testing: false, message: '', messageKind: '' };
  }

  private messageOf(error: any, fallback: string): string {
    const body = error?.error;
    return (body && typeof body === 'object' && body.error) || fallback;
  }

  get busy(): boolean {
    return this.forms.some(form => form.saving || form.testing);
  }

  /** What the state of an integration is called, and which of the shared status looks it takes. */
  stateOf(form: IntegrationForm): { word: string; css: string } {
    if (!form.plugin.configured) {
      return { word: 'Not set up', css: 'status-queued' };
    }
    return form.plugin.enabled ? { word: 'On', css: 'status-confirmed' } : { word: 'Off', css: 'status-queued' };
  }

  inputType(setting: IntegrationSetting): string {
    return setting.type === 'secret' ? 'password' : setting.type === 'url' ? 'url' : 'text';
  }

  placeholderOf(setting: IntegrationSetting): string {
    if (setting.type === 'secret') {
      return setting.hasValue ? 'Saved \u2013 leave empty to keep it' : '';
    }
    return setting.placeholder;
  }

  /** Something in the form differs from what is stored. */
  changed(form: IntegrationForm): boolean {
    return form.enabled !== form.plugin.enabled || form.plugin.settings.some(setting =>
      setting.type === 'secret' ? form.values[setting.key] !== '' : form.values[setting.key].trim() !== (setting.value || ''));
  }

  onEdited(form: IntegrationForm): void {
    form.message = '';
    form.messageKind = '';
  }

  test(form: IntegrationForm): void {
    if (form.testing || form.saving) {
      return;
    }

    form.testing = true;
    form.message = '';
    form.messageKind = '';

    this.subscriptions.add(this.workItemsApi.testIntegration(form.plugin.id, form.values).subscribe({
      next: result => {
        form.testing = false;
        form.message = result.message;
        form.messageKind = result.ok ? 'success' : 'error';
      },
      error: error => {
        console.error('Error testing an integration:', error);
        form.testing = false;
        form.message = this.messageOf(error, 'The connection could not be tested.');
        form.messageKind = 'error';
      }
    }));
  }

  save(form: IntegrationForm): void {
    if (form.saving || form.testing) {
      return;
    }

    form.saving = true;
    form.message = '';
    form.messageKind = '';

    this.subscriptions.add(this.workItemsApi.saveIntegration(form.plugin.id, form.enabled, form.values).subscribe({
      next: plugin => {
        const saved = this.formOf(plugin);
        saved.message = plugin.enabled ? `Saved. ${plugin.name} is switched on.` : 'Saved.';
        saved.messageKind = 'success';
        this.forms = this.forms.map(other => (other === form ? saved : other));

        // The pages show or hide what belongs to work items by the trackers in use.
        this.workItemsApi.refreshTrackers();
      },
      error: error => {
        console.error('Error saving an integration:', error);
        form.saving = false;
        form.message = this.messageOf(error, 'The integration could not be saved.');
        form.messageKind = 'error';
      }
    }));
  }

  close(): void {
    if (this.busy) {
      return; // a request is on its way; the dialog closes when it answers
    }
    this.closed.emit();
  }

  @HostListener('document:keydown.escape')
  onEscape(): void {
    this.close();
  }

  trackByKey(_index: number, setting: IntegrationSetting): string {
    return setting.key;
  }
}
