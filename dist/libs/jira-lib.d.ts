import { SnowflakeIssue, SnowflakePatch, SnowflakeSyncState } from './snowflake-jira-reconciliation';
export interface JiraConfig {
    jiraBaseURI: string;
    jiraUsername: string;
    jiraToken: string;
    jiraProjectKey: string;
    jiraIgnoreStatuses: string;
    jiraAssignee?: string;
    jiraAssigneeUseAccountId?: boolean;
    jiraWatchers?: string;
    jiraReconcileWatchers?: boolean;
    jiraWatcherRecovery?: boolean;
    jiraReopenTransition?: string;
    jiraPriorityMap?: string;
    jiraAddLabels?: string;
    testFindingsData?: string;
    transitionMap: Array<{
        status: string;
        transition: string;
    }>;
    dryRunTestData: boolean;
    jiraLinkIdOnCreation?: string;
    jiraLinkTypeOnCreation?: string;
    jiraLinkDirectionOnCreation?: string;
    jiraLinkIdOnClosure?: string;
    jiraLinkTypeOnClosure?: string;
    jiraLinkDirectionOnClosure?: string;
    includeAllProducts: boolean;
    skipProducts?: string;
    jiraLabelsConfig?: string;
    dueDateCritical?: string;
    dueDateHigh?: string;
    dueDateModerate?: string;
    dueDateLow?: string;
    jiraDueDateField?: string;
    jiraApiVersion?: string;
    jiraMaxRetries?: number;
    jiraRetryDelay?: number;
}
export interface LabelConfig {
    labelField: string;
    labelPrefix?: string;
    labelDelimiter?: string;
}
export type CustomFields = {
    [key: string]: string;
};
interface IssueType {
    name: string;
}
interface PriorityField {
    name?: string;
    id?: string;
}
interface IssueFields {
    summary: string;
    description?: string | any;
    issuetype?: IssueType;
    labels?: (string | undefined)[];
    priority?: PriorityField;
    project?: {
        key: string;
    };
    assignee?: {
        name?: string;
        accountId?: string;
    };
    duedate?: string;
    [key: string]: any;
    descriptionText?: string;
}
export interface NewIssueData {
    fields: IssueFields;
}
export interface Issue {
    id: string;
    key: string;
    fields: IssueFields;
    webUrl: string;
}
interface Transition {
    id: string;
    name: string;
    to?: {
        statusCategory?: {
            key?: string;
        };
    };
    fields?: {
        [fieldName: string]: any;
    };
}
export interface ADFNode {
    type: string;
    text?: string;
    version?: number;
    attrs?: {
        [key: string]: any;
    };
    content?: ADFNode[];
}
export declare function getDescriptionText(issue: Issue): string;
export declare function handleAxiosError(error: unknown): string;
export declare function resolveJiraApiVersion(jiraBaseURI: string, configuredVersion?: string): string;
export declare class Jira {
    private jiraBaseURI;
    private jiraProject;
    private axiosInstance;
    private transitionMap;
    private jiraAssignee?;
    private jiraAssigneeUseAccountId;
    private jiraIgnoreStatusesList;
    private isDryRun;
    private dryRunIssueCounter;
    private jiraLabelsConfig?;
    private jiraWatchers?;
    private watcherRecovery;
    private dueDateCritical;
    private dueDateHigh;
    private dueDateModerate;
    private dueDateLow;
    private jiraDueDateField;
    private cisaFeedCache;
    private apiVersion;
    constructor(jiraConfig: JiraConfig);
    private getApiPath;
    getCurrentUser(): Promise<any>;
    getIssue(issueId: string): Promise<any>;
    getCurrentStatus(issueId: string): Promise<any>;
    getIssueTransitions(issueId: string): Promise<Transition[]>;
    transitionIssueByName(issueId: string, transitionName: string): Promise<void>;
    reopenIssue(issueId: string, transitionName: string): Promise<void>;
    transitionIssueById(issueId: string, transitionId: string, transitionName: string, transition?: Transition): Promise<void>;
    addUserAsWatcher(issueId: string, watcher: string, isEnterprise?: boolean): Promise<void>;
    private retryWatcher404;
    reconcileWatchers(issueId: string): Promise<void>;
    removeCurrentUserAsWatcher(issueId: string): Promise<void>;
    private static formatLabelQuery;
    getAllManagedIssuesInJiraProject(requiredLabels: string[], includeIgnoredStatuses?: boolean): Promise<Issue[]>;
    static createSearchLabels(identifyingLabels: string[], config: LabelConfig[]): string[];
    createSearchLabels(identifyingLabels: string[], config: LabelConfig[]): string[];
    getAllSecurityHubIssuesInJiraProject(identifyingLabels: string[]): Promise<Issue[]>;
    /**
     * Fetches the CISA Known Exploited Vulnerabilities feed and returns the CISA date for a given CVE ID, if found.
     * Implements caching to avoid repeated API calls within a session.
     */
    private getCisaDueDate;
    getSnowflakeProjectPriorities(): Promise<string[]>;
    prepareSnowflakeFields(issue: NewIssueData, anchor: string): Promise<NewIssueData>;
    getSnowflakeIssue(issueId: string): Promise<SnowflakeIssue>;
    updateSnowflakeIssue(issueId: string, patch: SnowflakePatch): Promise<void>;
    reconcileSnowflakeWatchers(issueId: string): Promise<void>;
    createSnowflakeIssue(issue: NewIssueData, state: SnowflakeSyncState): Promise<Issue>;
    createNewIssue(issue: NewIssueData): Promise<Issue>;
    ensureSnowflakeIssueLink(issueKey: string, targetKey: string, linkType?: string, direction?: string): Promise<void>;
    linkIssues(newIssueKey: string, issueID: string, linkType?: string, linkDirection?: string): Promise<void>;
    updateIssueTitleById(issueId: string, updatedIssue: Partial<Issue>): Promise<void>;
    addCommentToIssueById(issueId: string, comment: string | ADFNode): Promise<void>;
    getNextTransition(currentStatus: string): string | undefined;
    applyWildcardTransition(issueId: string): Promise<boolean>;
    closeIssueUsingTransitionMap(issueId: string): Promise<void>;
    completeWorkflow(issueKey: string): Promise<void>;
    closeIssue(issueKey: string): Promise<void>;
}
export {};
