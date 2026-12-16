# Security Findings Visibility

## A GitHub Action that syncs AWS Security Hub or Snowflake findings with Jira

For detailed behavior, lifecycle differences, configuration, and the full feature matrix, see [Security Hub and SDL integration documentation](docs/security-hub-and-sdl-integrations.md).

1. Gets all current findings from Security Hub, filtered by the `Severity` of the findings (default is `CRITICAL,HIGH,MEDIUM`)

2. Creates Jira issues for findings that do not already have a Jira issue

- **To avoid duplicate issues**, the search criteria use default settings for three primary label identifiers: region label, AWS account ID label, and a label "security-hub" along with any custom label configurations provided (see jira-labels-config for example). Additionally, a comparison of the Jira issue description and finding title is made against the findings list. If there is a title match, the decision is based on the Resources list.

**_Note that modifications or deletions of labels may lead to duplicate issue creation_**

- For example, if a Jira ticket T1 already exists for a finding with title T1, and a new finding appears with the same title T1 but a different Resources list, the implementation treats these as distinct, resulting in two tickets with the same title but different resources.

3. Closes existing Jira issues in the target project if their associated findings are no longer active. For findings with the same title, closure is determined based on the resources’ presence. For example, if there are two tickets for finding T2 with different resources, `r1` and `r2`, and `r1` is no longer present, then only the T2 ticket with `r1` will be closed

## Tickets Consolidation

If ticket consolidation is enabled (refer to JIRA_CONSOLIDATE_TICKETS in the input section), a single ticket will be created for findings with the same title but different resources in each run. For example, if two findings titled "T2" are reported in a single run, the resources will be merged, and a single ticket will be created for both findings.

In the next run, if one or more findings under the title "T2" are reported again, these new findings will not be merged with the previous "T2" tickets. Instead, a new ticket will be created for the new "T2" findings, and the resources from this new run will be merged into it.

The closure of consolidated tickets depends on the resolution of all the resources listed in their description. For instance, if we have two "T2" tickets with resource lists [r1, r2] and [r3, r4], the first ticket will remain open until all resources are resolved (i.e., no longer present). If r1 and r3 are resolved, neither of the "T2" tickets will be closed. However, if r2 is also resolved, the first ticket will be closed.

## Snowflake view mode

Set `finding-source: snowflake` to read open rows from
`BUS_CMCS.PRIVATE.VW_GLOBAL_SECURITY_FINDINGS` (or another explicitly configured
view). This mode creates one Jira task per stable finding identity:

`TOOL_NAME + FISMA_ID + RESOURCE_ID + FINDING_ID`

The identity is stored as a hashed Jira label, so repeated runs are idempotent.
Every created issue also receives the fixed `snowflake-findings` provenance label
and a canonical FISMA ID and acronym label. Jira reconciliation searches only
the configured project and the exact FISMA label requested by the run, so manual
issues and issues created by other systems are excluded.

Snowflake mode queries every `OPEN` finding for exactly one configured FISMA ID
or acronym across all tools and severities by default. Set the optional
`snowflake-tool` input to one `TOOL_NAME`, such as `KUBEBENCH`, to process only
that tool. A tool-filtered run also requires the matching canonical Jira label
(for example, `tool-kubebench`) during reconciliation. This prevents a run for
one tool from closing tickets owned by another tool. Omit `snowflake-tool` to
retain the FISMA-wide, all-tools behavior.

### Snowflake severity selection

Set `snowflake-severities` independently in each team's workflow, or use the
`SNOWFLAKE_SEVERITIES` environment variable when running locally.

| Team selection | YAML input |
| --- | --- |
| Critical and High | `snowflake-severities: 'CRITICAL,HIGH'` |
| Critical, High, and Medium | `snowflake-severities: 'CRITICAL,HIGH,MEDIUM'` |
| Medium only | `snowflake-severities: 'MEDIUM'` |
| All severities (default) | Omit `snowflake-severities` |

The allowlist uses `NORMALIZED_SEVERITY`, not the scanner's original `SEVERITY`.
Allowed values are `CRITICAL`, `HIGH`, `MEDIUM`, `LOW`, `INFO`, `INFORMATIONAL`,
and `UNKNOWN`. Case and surrounding spaces are ignored; `INFO` and
`INFORMATIONAL` are aliases. Duplicate values are accepted. Invalid values and
empty comma-separated entries fail before Jira access. `aws-severities` applies
only to AWS Security Hub and does not control Snowflake mode.

Only selected `OPEN` findings are eligible for creation, updates, and reopening.
For example, a `CRITICAL,HIGH` run followed by a `MEDIUM` run leaves existing
Critical/High tickets untouched while their findings remain open. Repeated runs
reuse matching managed tickets rather than creating duplicates.

Closure checks still use **all open findings** within the configured view,
FISMA, and optional tool boundary. With `auto-close: 'true'`, a ticket can close
when its identity disappears from that complete open set, even if its severity
is excluded from the current allowlist. With the Snowflake default
`auto-close: 'false'`, no tickets close automatically. The `snowflake-max-rows`
ceiling applies before severity selection to the complete open set.


Snowflake-created issues honor the generic Jira configuration inputs for custom
fields, additional labels, assignees, watchers, due dates, priority, API
version, dry-run behavior, and issue links on creation and closure. Mandatory
Snowflake ownership and identity labels are always retained. In addition to the
canonical `severity-<value>` label, issues receive a plain normalized severity
label so the existing severity-based due-date configuration applies correctly.

To place Snowflake Tasks under an epic in Jira Cloud, set
`jira-custom-fields: '{"parent":{"key":"KAN-5"}}'`. The configured parent is
applied on creation and reconciled on existing matched tickets. Removing
`parent` from configuration preserves the existing parent. Jira validates the
parent's permissions and issue hierarchy. `jira-link-id-on-creation` creates a
separate issue link; it does not assign epic membership. Other configured keys
must use `customfield_<id>`.

Matched Snowflake tickets are refreshed on each run, including after reopening.

In Snowflake mode, CRITICAL findings automatically use `Critical` when it is
available in the target project, otherwise `Highest`. No workflow input is
needed for this fallback. Availability is checked before Jira mutations, once
per run when CRITICAL findings exist without an explicit override. Jira Cloud
uses project-filtered priority search; Enterprise/API v2 uses Task creation
metadata. If neither priority is available, or discovery fails, the run stops
with an actionable error before creating, updating, reopening, or closing issues.

`jira-priority-map` is optional and takes precedence over automatic selection.
For example, to always use `Highest`, even when `Critical` is available:

```yaml
jira-priority-map: '{"CRITICAL":"Highest"}'
```

The same input is available as `JIRA_PRIORITY_MAP` when using environment
variables. Keys are case-insensitive normalized severities (`CRITICAL`, `HIGH`,
`MEDIUM`, `LOW`, `INFO`, `INFORMATIONAL`, `UNKNOWN`); priority names retain their
case and must exist and be available in the target Jira project. Invalid JSON,
unknown severity keys, duplicate normalized keys, and empty/non-string priority
names fail before external requests. Other unmapped severities keep the defaults:
High, Medium, Low, and Lowest for INFO/INFORMATIONAL/UNKNOWN. No priority is
created. An explicitly configured CRITICAL mapping bypasses discovery and does
not fall back if Jira rejects the configured name.
Changes to the mapping reconcile existing tickets, including reopened tickets;
unchanged mappings do not repeatedly update priority. Severity labels and due
dates still use finding severity, not the mapped Jira priority. This input does
not change the direct AWS Security Hub path.

The sync merges mandatory labels, `jira-add-labels`, and `jira-labels-config`
labels while preserving the existing `global-finding-*` identity and human
labels. It removes obsolete labels that it previously added and old canonical
severity labels. A Jira issue property records label and due-date ownership.
Unchanged findings and configuration do not produce repeated field updates.

Summary, priority, explicitly configured `customfield_*` fields, and the
configured assignee follow the current finding/configuration. Unconfigured
fields are preserved; configured custom-field values (including multi-select
lists) are authoritative. Description updates replace only the marked
Snowflake-managed section, preserving notes and formatting outside it. For
legacy tickets without markers, the existing description is retained and a
managed section is appended once.

Severity-based due dates use a fixed anchor: the source creation timestamp,
then the Jira creation timestamp, then the first synchronization time. CISA
due dates take precedence when available. The anchor is persisted; later runs
do not extend the deadline simply because time has passed. Existing dates
with unknown ownership and manual overrides are preserved. Dates last written
by this sync can change when severity or due-date configuration changes.

Set `jira-reconcile-watchers: 'true'` to add missing configured watchers on
matched tickets; existing watchers are retained. Watcher failures report
partial success with the issue key. These reconciliation rules apply only to
`finding-source: snowflake`; the direct AWS Security Hub sync is unchanged.

In Snowflake mode, `jira-labels-config` supports `severity`,
`normalizedSeverity`, `toolName`, `fismaId`, `fismaAcronym`, `resourceId`,
`findingId`, `source`, `CVE`, and primitive fields found directly in
`RAW_FINDING`. Security Hub-only fields such as `accountId`, `region`,
`identify`, `ProductName`, provider fields, company fields, and standards
control fields are ignored. Snowflake tickets never receive the
`security-hub` label or fabricated AWS account and region values.

Automatic close defaults to `false` in Snowflake mode and remains `true` in AWS
mode. Enable Snowflake auto-close only after validating that every expected tool
in the selected boundary supplied a complete authoritative result and that
absence from the view reliably means resolution.

When a Snowflake finding returns and matches the severity allowlist, the sync searches managed issues across all
statuses, independently of `jira-ignore-statuses`. It reopens the most recently
updated closed ticket for that finding identity if no active ticket exists.
Configure `jira-reopen-transition` with a transition name available in your
Jira workflow. The sync checks that the transition is available on the issue
and leads to an active status, then verifies that Jira reports an active,
unresolved issue afterward. If the
transition is missing or reopening cannot be verified, the run fails without
creating a replacement ticket. Multiple tickets with the same identity produce
a warning; an existing active ticket takes precedence.

The view must expose these columns:

`FISMA_ID`, `FISMA_ACRONYM`, `RESOURCE_ID`, `FINDING_ID`, `TOOL_NAME`,
`STATUS`, `SEVERITY`, `CREATED_AT`, `CLOSED_AT`, `RAW_FINDING`, `FINDING_AGE`,
`NORMALIZED_SEVERITY`, and `SEVERITY_SCORE`.

Exactly one `snowflake-fisma-ids` or `snowflake-fisma-acronyms` value is
mandatory. The action refuses a global-view query without one authoritative
FISMA boundary.
It also fetches one row beyond `snowflake-max-rows` and aborts before Jira
reconciliation if the configured ceiling is exceeded.

Key-pair authentication is the default. Give the service role only the access it
needs; adapt role and warehouse names to your Snowflake account:

```sql
GRANT USAGE ON WAREHOUSE TEAM_CMCS_WH TO ROLE MACFC_JIRA_SYNC_ROLE;
GRANT USAGE ON DATABASE BUS_CMCS TO ROLE MACFC_JIRA_SYNC_ROLE;
GRANT USAGE ON SCHEMA BUS_CMCS.PRIVATE TO ROLE MACFC_JIRA_SYNC_ROLE;
GRANT SELECT ON VIEW BUS_CMCS.PRIVATE.VW_GLOBAL_SECURITY_FINDINGS
  TO ROLE MACFC_JIRA_SYNC_ROLE;
```

Store the private key, passphrase, Snowflake account/user, and Jira token as
GitHub Actions secrets. Do not put them directly in workflow YAML.

```yaml
name: Sync Snowflake security findings to Jira

on:
  workflow_dispatch:
  schedule:
    - cron: '17 * * * *'

permissions:
  contents: read

jobs:
  sync:
    runs-on: ubuntu-latest
    steps:
      - uses: Enterprise-CMCS/mac-fc-security-hub-visibility@<pinned-commit-sha>
        with:
          finding-source: snowflake
          jira-base-uri: https://jiraent.cms.gov
          jira-username: ${{ secrets.JIRA_USERNAME }}
          jira-token: ${{ secrets.JIRA_TOKEN }}
          jira-project-key: MACFC
          jira-transition-map: '*:Done'
          jira-api-version: '2'

          snowflake-account: ${{ secrets.SNOWFLAKE_ACCOUNT }}
          snowflake-username: ${{ secrets.SNOWFLAKE_USERNAME }}
          snowflake-authenticator: SNOWFLAKE_JWT
          snowflake-private-key: ${{ secrets.SNOWFLAKE_PRIVATE_KEY }}
          snowflake-private-key-passphrase: ${{ secrets.SNOWFLAKE_PRIVATE_KEY_PASSPHRASE }}
          snowflake-warehouse: TEAM_CMCS_WH
          snowflake-role: MACFC_JIRA_SYNC_ROLE
          snowflake-fisma-acronyms: MAC-FC
          # snowflake-severities: 'CRITICAL,HIGH' # Optional; omit for all
          # snowflake-tool: KUBEBENCH # Optional; omit to reconcile every tool
          dry-run-test-data: 'true'
```

Start with `dry-run-test-data: 'true'`. Dry run performs the Snowflake read and
Jira search but logs Jira mutations instead of executing them. An inert copyable
workflow template is available at
[`examples/snowflake-view-sync.yml`](examples/snowflake-view-sync.yml); it is not
installed under `.github/workflows`, so adding it does not schedule a sync.

## Tenable Recognition

If Tenable findings are reported under the "Default" product name, this implementation will identify the findings based on the product fields and treat them as if they are under the product name "Tenable."

## Outputs

The action provides the following outputs:

- **updates**: List of URLs of created issues.
- **total**: Count of updates made during the run.
- **created**: Count of newly created issues.
- **closed**: Count of issues closed during the run.
- **create-issue-errors**: Count of errors encountered during Jira issue creation.
- **link-issue-errors-on-creation** (v2.2.1): Count of errors encountered during Jira issue linking at creation time.
- **link-issue-errors-on-closure** (v2.2.1): Count of errors encountered during Jira issue linking at closure time.
- **jql**: Jira search URL for the issues changed during the run.

In Snowflake mode, `total` counts created, updated, reopened, and closed issues once each. A reopen followed by a field update counts once. Unchanged issues and watcher- or link-only maintenance contribute zero. `updates` contains comma-separated URLs of newly created issues. `jql` covers all four change types and is empty when there are no searchable issues.

With `dry-run-test-data: 'true'`, Snowflake counts planned changes. `updates` is empty and `jql` includes only existing Jira issues. During a partial failure, the action publishes completed work and error counts before failing the step. A workflow step with `if: always()` can read those outputs. A failure before reconciliation, such as a failed Snowflake read, leaves the outputs unset. See [Snowflake error reporting](docs/security-hub-and-sdl-integrations.md#48-authentication-and-observability).

For example, You can refer to this [Slack Alert Example](https://github.com/Enterprise-CMCS/mac-fc-security-hub-visibility/blob/v2/.github/workflows/test.yml) for a working implementation of Slack notifications in your Security Hub integration workflow.

## Inputs

Inputs can either be provided by GitHub Action YAML, Please see `action.yml` or if being run locally via environment variables. In GitHub Action YAML files, input variables are lowercase and separated by dashes." For example, the environment variable `JIRA_BASE_URI` would be `jira-base-uri` if set in a GitHub Action YAML file.

### JIRA_BASE_URI

**Required: No**

**Default Value: https://jiraent.cms.gov**

Specifies the base URI prepended to all API calls.

### JIRA_USERNAME

**Required: Yes**

**Default Value: N/A**

Jira Username used to authenticate.

### JIRA_TOKEN

**Required: Yes**

**Default Value: N/A**

Jira Personal Access Token used to authenticate.

### JIRA_PROJECT

**Required: Yes**

**Default Value: N/A**

The Jira Project in which Security Hub tickets should be created in by this tool.

### JIRA_IGNORE_STATUSES

**Required: No**

**Default Value: 'Done, Closed, Resolved'**

Specifies the Jira issue statuses to omit when refreshing Security Hub Jira issues.

### JIRA_ASSIGNEE

**Required: No**

**Default Value: N/A**

Assignee to be used for any ticket created by this tool.

### JIRA_CUSTOM_FIELDS

**Required: No**

**Default Value: N/A**

JSON string of Jira custom field keys/values, e.g. `{ "customfield_14117": "example-value" }`

### JIRA_API_VERSION

**Required: No**

**Default Value: 3**

Specifies which Jira API version to use for communication with Jira. This affects both the API endpoints and the data formats used for descriptions and comments.

- **v3**: Uses modern Atlassian Document Format (ADF) for rich text descriptions and comments. Recommended for Atlassian Cloud instances.
- **v2**: Uses plain text format with Jira markup for descriptions and comments. Required for older Enterprise Jira instances that don't support ADF.

**Example usage in GitHub Actions:**

```yaml
- uses: your-action
  with:
    jira-api-version: '2' # Use v2 for Enterprise Jira
    # ... other inputs
```

### AWS_SEVERITIES

**Required: No**

**Default Value: 'CRITICAL,HIGH,MEDIUM'**

Comma separated list of AWS Security Hub finding severities for which this tool should create Jira Issues.

### AWS_REGION

**Required: No**

**Default Value: us-east-1**

AWS Region to target

### SECURITY_HUB_NEW_ISSUE_DELAY

**Required: No**

**Default Value: 86400000**

Delay in milliseconds for filtering out ephemeral issues. The default value of 86400000 is 24 hours.

### AUTO_CLOSE

**Required: No**

**Default Value: true**

If set to true, when a Security Hub finding is resolved, the corresponding Jira issue will be closed. If set to false, the description will be updated and a comment will be added indicating the finding has been resolved, but the Jira Issue status will not change. The closure has following modes

**Full Transition Handling**

The **Full Transition Handling** feature operates automatically when the `jira-transition-map` is not specified. It helps manage issue resolution by automatically transitioning issues through the workflow towards a final status.

### How It Works

- **Automatic Transitioning**: The feature attempts to move the issue to one of the commonly used closing statuses, which are:

- `done`

- `closed`

- `close`

- `complete`

- `completed`

- `deploy`

- `deployed`

- **Stopping Point**: If the workflow does not include any of these closing statuses, the system will transition the issue to the final status in the workflow that is not a reject status.

- **Reject Statuses**: The system avoids transitioning to statuses that indicate rejection or cancellation, such as:

- `canceled`

- `backout`

- `rejected`

- `cancel`

- `reject`

- `block`

- `blocked`

For example If there's a workflow which has following transition rules

![Workflow](image.png)

In this example:

- If an issue is at the `To-Do` status, the feature will attempt to transition through `Progress` and `Worked`.

- Since `Worked` is the last status before the end of the workflow and does not fall into the reject categories, the transition handling will stop there.

This feature ensures that issues are moved efficiently through the workflow towards a completion state, minimizing the need for manual intervention.

**Note**: `If the full transition handling feature does not stop at the desired status, consider specifying the transition map using jira-transition-map variable`

### JIRA_TRANSITION_MAP

When the `AUTO_CLOSE` feature is enabled, the `TRANSITION_MAP` defines which transitions to execute for statuses that are not terminal. Terminal statuses are those where no further action is needed (often 'Done' or similar).

### Overview

- **Purpose**: Automate issue transitions based on the specified path to the closure transition.

- **Format**: A string of semi-colon separated `status:transition` pairs, where each pair maps a status to its transition.

- **Case Insensitive**: Statuses and transitions are not case-sensitive

### Example

Let' say there is a jira workflow with the following transition rules.

**Jira Workflow:**

`[In Progress] --To QA--> [In QA] --To Test--> [In Test] -- Complete --> [Done]`

_Note: [In Progress] is status of issue and the QA is transition name_

**Transition Map:**

`"In Progress:To QA, In QA:To Test, In Test:Complete"`

- The map provides transitions for statuses except 'Done', which is terminal.

- The system will follow the map's transitions until it reaches a terminal status or detects a loop.

**Guide to Specify Transition Map**

To get jira workflow transition information

1.  **View Transition Details**:

- Open an issue in Jira and click on the status dropdown menu to see the list of available transitions.

![enter image description here](https://lh3.googleusercontent.com/d/1Eqz5TOdLPNYaDdaCzyrXvVM16PQl9Xkm=s320?authuser=0)

![enter image description here](https://lh3.googleusercontent.com/d/1FgBBdT2XAVqjtGdpx_wZkh30tKoMhFhn=s320?authuser=0)

2.  **Define Transition Rules**:

- Suppose the current status is "In Progress" with possible transitions to "Validate," "Block," and "Cancel." If you want to automate moving to "Validate," add this rule to your transition map:

`In Progress: Validate`

- To continue the issue's progress through the workflow, include the next transition. For instance, if "Validate" leads to "In Review" and you want to set up a transition to "Approve," use:

`In Progress: Validate; In review: Approve`

3.  **Update the Transition Map**:

- Add all relevant `status:transition` pairs to ensure the issue moves through the desired states according to your workflow.

### Wild Card Transition Support

If your Jira workflow allows transitions from many or all statuses to another status (such as "Done"), you can use the `*` wildcard in the transition map to specify this. For example, if your Jira workflow permits transitions from any status to "Done," your transition map should be:

```

* : Done

```

The wildcard has priority in this integration. This means that when processing transitions, the system will first apply any wildcard rules before considering other specific transitions. So, if you have a wildcard transition and other defined transitions in your map, the wildcard transition will be executed first, and then the system will proceed with the other transitions according to the rules defined.

### DRY_RUN

**Required: No**

**Default Value: false**

Execute a sync but only log API calls to Jira which would create/modify Jira Issues.

### `jira-link-id-on-creation` (v2.2.1)

**Required: No**

**Default Value: None**

**Description:** This field specifies the Jira link ID to which the newly created issue will be linked. If a value is provided, the issue will be associated with this link ID. If not specified, the issue will remain unlinked.

### `jira-link-type-on-creation` (v2.2.1)

**Required: No**

**Default Value: 'Relates'**

**Description:** Defines the type of relationship between the new issue and the feature issue specified by the `jira-link-id-on-creation`. The default relationship is 'Relates'. Other types can be used depending on your Jira configuration, such as 'Blocks', 'Is blocked by', or 'Duplicates'.

### `include-all-products`

**Required: No**

**Default Value: false**

**Description:** A boolean flag that determines whether findings from all products should be included in the sync process. When set to true, the tool will include findings from other products beyond those specified. When false, only findings from the specified products will be processed.

### `skip-products`

**Required: No**

**Default Value: None**

**Description:** A comma-separated list of product names for which findings should be excluded from the sync. This allows you to omit specific products from the synchronization process.

### `jira-link-direction-on-creation` (v2.2.1)

**Required: No**

**Default Value: None**

**Description:** Specifies the direction of the issue link in Jira, which can be either 'inward' or 'outward'. 'Inward' means the new issue will be linked to the feature issue, while 'outward' means the feature issue will be linked to the new issue.

### `jira-link-id-on-closure` (v2.2.1)

**Required: No**

**Default Value: None**

**Description:** This field specifies the Jira link ID to which the closed issue will be linked. If a value is provided, the issue will be associated with this link ID. If not specified, the issue will remain unlinked.

### `jira-link-type-on-closure` (v2.2.1)

**Required: No**

**Default Value: 'Relates'**

**Description:** Defines the type of relationship between the closed issue and the linking issue specified by the `jira-link-id-on-closure`. The default relationship is 'Relates'. Other types can be used depending on your Jira configuration, such as 'Blocks', 'Is blocked by', or 'Duplicates'.

### `jira-link-direction-on-closure` (v2.2.1)

**Required: No**

**Default Value: None**

**Description:** Specifies the direction of the issue link in Jira, which can be either 'inward' or 'outward'. 'Inward' means the closed issue will be linked to the linking issue, while 'outward' means the linking issue will be linked to the closed issue.

### `jira-labels-config`

**Required: No**

**Default Value: None**

**Description:** Specifies a stringified configuration for labels to be applied to the Jira issue. Labels are used to categorize and tag issues, making them easier to search and filter.

Example: `jira-labels-config:` `"[{\"labelField\":\"ProductName\",\"labelPrefix\":\"product\",\"labelDelimiter\":\":\"},{\"labelField\":\"severity\"},{\"labelField\":\"accountId\",\"labelDelimiter\":\":\",\"labelPrefix\":\"account\"},{\"labelField\":\"region\"}]"`

Result of the custom labeling above the labels on the issues created will be: "product:Tenable" "High" "account:abc123" "us-east-1"

## CVE Label Handling Behavior (v2.2.2)

If the **CVE** field is specified in the labels configuration, the automation applies special handling to avoid errors caused by label length limits.

### Behavior

- If the **CVE** field contains **multiple CVE entries**, the system assigns a **`multi-cve`** label.  
  The individual CVE IDs can be found in the issue description.

- If the **CVE** field contains **a single CVE entry**, that CVE ID is added directly as a label.

### Purpose

This approach prevents errors that may occur when label values exceed the allowed length.

### `jira-watchers`

**Required: No**

**Default Value: ''**

**Description:** Comma separated list of User Emails for Atlassion Jira or User EUA IDs for Enterprise Jira.

Watcher operations retry a newly created issue's 404 responses after 1, 2, and 4 seconds. A watcher failure is logged with the issue key as a partial success; issue creation is not retried.

### `jira-reconcile-watchers`

**Required: No**

**Default Value: false**

**Description:** In Snowflake mode, add missing configured watchers to existing active managed tickets on later runs. Set to `true` to repair tickets whose watcher setup previously failed.

### `jira-add-labels`

**Required: No**

**Default Value: ''**

**Description:** Comma separated list of Labels to be added on newly created issues.

## `jira-consolidate-tickets`

**Required: No**

**Default Value: false**

**Description:** a boolean (true/false) to enable/disable the ticket consolidation per run

## `test-findings-data`

**Required: No**

**Default Value: ''**

**Description:** JSON string of raw findings list to test security hub jira sync

## Local Testing

See test-infrastructure/jira-container/README.md for instructions on how to run against local Jira container

## Due Date Automation

Automatically assigns a due date to newly created Jira issues based on the severity of the Security Hub finding.

When a Jira issue is created, the system checks for a severity label (CRITICAL, HIGH, MODERATE, or LOW) and calculates the due date by adding a configurable number of days to the current date.
The resulting date is formatted as YYYY-MM-DD and added to the duedate field.

**Default Due Dates by Severity**

You can customize these defaults via GitHub Action inputs or environment variables.

| Severity | Input Name          | Default (Days) |
| -------- | ------------------- | -------------- |
| Critical | `due-date-critical` | 15             |
| High     | `due-date-high`     | 30             |
| Moderate | `due-date-moderate` | 90             |
| Low      | `due-date-low`      | 365            |

**Configuring the Due Date Field**

By default, the due date is set in the standard Jira `duedate` field. However, you can specify a different field (e.g., a custom field) using the `jira-duedate-field` input.

| Input Name         | Default Value | Description                                                                    |
| ------------------ | ------------- | ------------------------------------------------------------------------------ |
| `business-duedate` | `duedate`     | The Jira field ID to use for setting the due date (e.g., `customfield_xxxxx`). |

** Examples of GitHub Action inputs: **

- due-date-critical: 3
- due-date-high: 6
- due-date-moderate: 9
- due-date-low: 12

## How to Find a Custom Field ID in Jira

1. Access Jira Administration
   Ensure you're logged in as a Jira Admin.

- Go to: Jira Settings → Issues → Custom Fields

2. Locate the Custom Field

- Use the search bar to find the field you're interested in.

3. Open Field Details

- Click the three-dot menu next to the field and select Edit Details.

4. Find the Field ID

- You'll be redirected to a new URL. The custom field ID will appear in the URL, formatted like this:

  `id=<field_id>`

- The field name will be: customfield\_<field_id>

This logic now attempts to fetch due dates from the CISA Known Exploited Vulnerabilities (KEV) feed when a CVE ID is present.
If found, it uses the CISA due date.
If no CISA due date is found, it falls back to our severity-based default due dates.

## Contributing

### How to Modify Code and Create a Pull Request

If you want to contribute changes to this project, follow these steps:

1. **Make your changes**: Edit the code as needed in your local branch.

2. **Build the project**: After making changes, you must rebuild the distribution files:

   ```bash
   pnpm install
   pnpm build
   ```

3. **Important**: **Do NOT use `npm install`**. Using `npm install` instead of `pnpm install` may result in the failure of the `check-dist` action in CI/CD. This project uses `pnpm` as its package manager, and using `npm` will create an incompatible `package-lock.json` file.

4. **Commit your changes**: Once the build is successful, commit your changes including the updated distribution files.

5. **Create a Pull Request**: Push your branch and open a PR for review.

Version 2.1.2 : This update intentionally causes the job to fail when the Jira 2,000 issue-linking limit is reached or when issue creation/linking fails, validating proper error handling and logging.
