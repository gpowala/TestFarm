/** A work item of a tracker linked to a test. */
export interface WorkItemLink {
  Id: number;
  TestId: number;
  /** The plugin of the tracker the item lives in. */
  PluginId: string;
  /** Null when that plugin is no longer installed. */
  PluginName: string | null;
  /** The item as its tracker names it. */
  Key: string;
  /** The key as it is shown ("#48213"). */
  Label: string;
  /** The title the item had when it was last looked up. */
  Title: string | null;
  CreatedBy: string | null;
  CreationTimestamp: string;
}

/** A work item as its tracker describes it. Which tracker that is does not matter here. */
export interface WorkItem {
  key: string;
  label: string;
  title: string;
  /** "User Story", "Bug" - whatever the tracker calls its kinds. */
  type: string | null;
  state: string | null;
  assignedTo: string | null;
  /** The page of the item in its tracker. */
  url: string | null;
  /** Plain text, shortened. */
  description: string;
  changedAt: string | null;
  /** More about the item, as label and value, in the tracker's own words. */
  fields: { label: string; value: string }[];
}

export interface WorkItemDetails {
  link: WorkItemLink;
  item: WorkItem;
  fetchedAt: string;
}

/** A tracker that tests can be linked to right now. */
export interface WorkItemTracker {
  id: string;
  name: string;
  /** What one item is called in a sentence ("work item"). */
  itemNoun: string;
  /** What to type to name an item. */
  referenceHint: string;
}

/** One thing an integration needs to be told, as its plugin describes it. */
export interface IntegrationSetting {
  key: string;
  label: string;
  type: 'text' | 'url' | 'secret';
  required: boolean;
  placeholder: string;
  hint: string;
  /** The stored value; absent for a secret. */
  value?: string;
  /** For a secret: whether one is stored. The secret itself never leaves the backend. */
  hasValue?: boolean;
}

/** An installed plugin and what is configured for it. */
export interface Integration {
  id: string;
  name: string;
  description: string;
  itemNoun: string;
  referenceHint: string;
  enabled: boolean;
  /** Everything it requires is there. */
  configured: boolean;
  updatedBy: string | null;
  updateTimestamp: string | null;
  settings: IntegrationSetting[];
}

export interface IntegrationsResponse {
  /** Whether the backend encrypts secrets before storing them. */
  secretsEncrypted: boolean;
  plugins: Integration[];
}
