import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest'
import {
  normalizeSnowflakeSeverities,
  configuredSnowflakeLabels,
  findingIdentity,
  findingIdentityLabel,
  findingFismaLabels,
  reconciliationFismaLabel,
  reconciliationLabels,
  reconciliationToolLabel,
  findingTitle,
  jiraPriority,
  parseJiraPriorityMap,
  SNOWFLAKE_FINDINGS_LABEL
} from '../global-findings-jira-sync'
import {GlobalFindingsJiraSync} from '../global-findings-jira-sync'
import {Jira, JiraConfig, NewIssueData} from '../libs/jira-lib'
import {GlobalSecurityFinding} from '../libs/snowflake-lib'
import {SnowflakeFindings, SnowflakeFindingsConfig} from '../libs/snowflake-lib'
import {SnowflakeIssue} from '../libs/snowflake-jira-reconciliation'

describe('Snowflake severity selection', () => {
  it('defaults to all and normalizes aliases and duplicates', () => {
    expect(normalizeSnowflakeSeverities()).toEqual([])
    expect(
      normalizeSnowflakeSeverities([
        ' high ',
        'CRITICAL',
        'high',
        'informational',
        'INFO'
      ])
    ).toEqual(['HIGH', 'CRITICAL', 'INFO'])
  })
  it.each([
    {values: []},
    {values: ['']},
    {values: ['HIGH', '']},
    {values: ['URGENT']}
  ])('rejects invalid selections %j', ({values}) => {
    expect(() => normalizeSnowflakeSeverities(values)).toThrow(
      /snowflake-severities/
    )
  })
})

describe('Snowflake priority mapping', () => {
  it.each([
    ['CRITICAL', 'Critical'],
    ['HIGH', 'High'],
    ['MEDIUM', 'Medium'],
    ['LOW', 'Low'],
    ['INFO', 'Lowest'],
    ['INFORMATIONAL', 'Lowest'],
    ['UNKNOWN', 'Lowest']
  ])('preserves the default priority for %s', (severity, priority) => {
    expect(jiraPriority(severity, parseJiraPriorityMap())).toBe(priority)
  })

  it('normalizes severity keys, preserves Jira name case, and retains unmapped defaults', () => {
    const map = parseJiraPriorityMap('{" critical ":" Highest ","INFO":"Low"}')
    expect(jiraPriority('CRITICAL', map)).toBe('Highest')
    expect(jiraPriority('INFO', map)).toBe('Low')
    expect(jiraPriority('HIGH', map)).toBe('High')
    expect(parseJiraPriorityMap('  ')).toEqual({})
  })

  it.each([
    'broken',
    'null',
    '[]',
    '"Highest"',
    '{"FATAL":"Highest"}',
    '{"CRITICAL":" "}',
    '{"CRITICAL":1}',
    '{"CRITICAL":null}',
    '{"critical":"Highest","CRITICAL":"Critical"}'
  ])('rejects invalid configuration before external requests: %s', input => {
    expect(
      () =>
        new GlobalFindingsJiraSync(
          jiraConfig({jiraPriorityMap: input}),
          snowflakeConfig(),
          false
        )
    ).toThrow('jira-priority-map')
  })
})

function finding(
  overrides: Partial<GlobalSecurityFinding> = {}
): GlobalSecurityFinding {
  return {
    fismaId: 'FISMA-1',
    fismaAcronym: 'MAC-FC',
    resourceId: 'arn:aws:s3:::example',
    findingId: 'finding-1',
    toolName: 'SECURITYHUB',
    status: 'OPEN',
    severity: 'HIGH',
    normalizedSeverity: 'HIGH',
    severityScore: 3,
    findingAge: 12,
    rawFinding: {TITLE: 'Public S3 bucket'},
    ...overrides
  }
}

describe('global finding identity', () => {
  it('is stable for the same finding and changes with resource identity', () => {
    const first = finding()
    expect(findingIdentity(first)).toBe(
      'SECURITYHUB|FISMA-1|arn:aws:s3:::example|finding-1'
    )
    expect(findingIdentityLabel(first)).toBe(findingIdentityLabel({...first}))
    expect(
      findingIdentityLabel(finding({resourceId: 'arn:aws:s3:::different'}))
    ).not.toBe(findingIdentityLabel(first))
  })

  it('uses a source title and falls back to the finding id', () => {
    expect(findingTitle(finding())).toBe('Public S3 bucket')
    expect(findingTitle(finding({rawFinding: {}}))).toBe(
      'SECURITYHUB finding finding-1'
    )
  })

  it('keeps FISMA ownership labels separate from finding identity', () => {
    expect(SNOWFLAKE_FINDINGS_LABEL).toBe('snowflake-findings')
    expect(findingFismaLabels(finding())).toEqual([
      'fisma-id-fisma-1',
      'fisma-acronym-mac-fc'
    ])
    expect(
      reconciliationFismaLabel({fismaIds: ['FISMA-1'], fismaAcronyms: []})
    ).toBe('fisma-id-fisma-1')
    expect(
      reconciliationFismaLabel({fismaIds: [], fismaAcronyms: ['MAC-FC']})
    ).toBe('fisma-acronym-mac-fc')
    expect(reconciliationToolLabel('KUBEBENCH')).toBe('tool-kubebench')
    expect(reconciliationToolLabel()).toBeUndefined()
    expect(
      reconciliationLabels({
        fismaIds: [],
        fismaAcronyms: ['MAC-FC']
      })
    ).toEqual([
      'global-security-findings',
      'snowflake-findings',
      'fisma-acronym-mac-fc'
    ])
    expect(
      reconciliationLabels({
        fismaIds: [],
        fismaAcronyms: ['MAC-FC'],
        toolName: 'KUBEBENCH'
      })
    ).toEqual([
      'global-security-findings',
      'snowflake-findings',
      'fisma-acronym-mac-fc',
      'tool-kubebench'
    ])
  })

  it('builds compatible Snowflake labels and ignores Security Hub-only fields', () => {
    expect(
      configuredSnowflakeLabels(
        finding({rawFinding: {CVE: 'CVE-2026-12345', RULE: 'cis rule'}}),
        [
          {labelField: 'severity'},
          {labelField: 'toolName', labelPrefix: 'tool', labelDelimiter: ':'},
          {
            labelField: 'fismaAcronym',
            labelPrefix: 'fisma',
            labelDelimiter: ':'
          },
          {labelField: 'CVE'},
          {labelField: 'RULE', labelPrefix: 'rule', labelDelimiter: ':'},
          {labelField: 'accountId'},
          {labelField: 'region'},
          {labelField: 'ProductName'}
        ]
      )
    ).toEqual([
      'HIGH',
      'tool:SECURITYHUB',
      'fisma:MAC-FC',
      'CVE-2026-12345',
      'rule:cisrule'
    ])
  })

  it('normalizes INFO for compatible severity labels', () => {
    expect(
      configuredSnowflakeLabels(finding({normalizedSeverity: 'INFO'}), [
        {labelField: 'severity'}
      ])
    ).toEqual(['INFORMATIONAL'])
  })
})

function jiraConfig(overrides: Partial<JiraConfig> = {}): JiraConfig {
  return {
    jiraBaseURI: 'https://sfji.atlassian.net',
    jiraUsername: 'user@example.com',
    jiraToken: 'token',
    jiraProjectKey: 'MACFC',
    jiraIgnoreStatuses: 'Done, Closed, Resolved',
    jiraAssignee: 'account-id-1',
    jiraWatchers: '',
    jiraAddLabels: 'team-label, another-label',
    transitionMap: [],
    dryRunTestData: true,
    includeAllProducts: false,
    jiraApiVersion: '3',
    jiraLabelsConfig: JSON.stringify([
      {labelField: 'severity'},
      {labelField: 'toolName', labelPrefix: 'configured', labelDelimiter: '-'},
      {labelField: 'accountId'}
    ]),
    jiraLinkIdOnCreation: 'MACFC-1',
    jiraLinkTypeOnCreation: 'Relates',
    jiraLinkDirectionOnCreation: 'inward',
    jiraLinkIdOnClosure: 'MACFC-2',
    jiraLinkTypeOnClosure: 'Blocks',
    jiraLinkDirectionOnClosure: 'outward',
    ...overrides
  }
}

function snowflakeConfig(): SnowflakeFindingsConfig {
  return {
    account: 'account',
    username: 'username',
    privateKey: 'private-key',
    authenticator: 'SNOWFLAKE_JWT',
    warehouse: 'warehouse',
    database: 'BUS_CMCS',
    schema: 'PRIVATE',
    view: 'BUS_CMCS.PRIVATE.VW_GLOBAL_SECURITY_FINDINGS',
    fismaIds: [],
    fismaAcronyms: ['MAC-FC'],
    toolName: 'KUBEBENCH',
    maxRows: 100
  }
}

describe('Snowflake Jira configuration', () => {
  beforeEach(() => {
    vi.spyOn(Jira.prototype, 'getSnowflakeProjectPriorities').mockResolvedValue(
      ['Critical', 'Highest', 'High', 'Medium', 'Low', 'Lowest']
    )
    vi.spyOn(Jira.prototype, 'getSnowflakeIssue').mockImplementation(
      async key => {
        const issues = await vi.mocked(
          Jira.prototype.getAllManagedIssuesInJiraProject
        ).mock.results[0].value
        const issue = issues.find(
          (candidate: {key: string}) => candidate.key === key
        )
        return {
          ...issue,
          fields: {...issue.fields, created: '2026-10-01T00:00:00Z'}
        }
      }
    )
  })
  afterEach(() => vi.restoreAllMocks())

  it.each(['MEDIUM', 'LOW', 'INFO'])(
    'leaves excluded open %s tickets untouched with auto-close enabled',
    async severity => {
      const source = finding({normalizedSeverity: severity})
      vi.spyOn(
        SnowflakeFindings.prototype,
        'getOpenFindings'
      ).mockResolvedValue([source])
      vi.spyOn(
        Jira.prototype,
        'getAllManagedIssuesInJiraProject'
      ).mockResolvedValue([
        {
          id: '1',
          key: 'MACFC-1',
          webUrl: '',
          fields: {
            summary: 'Existing',
            labels: [findingIdentityLabel(source)]
          }
        }
      ])
      const close = vi.spyOn(Jira.prototype, 'closeIssue')
      const create = vi.spyOn(Jira.prototype, 'createSnowflakeIssue')
      const update = vi.spyOn(Jira.prototype, 'updateSnowflakeIssue')
      const reopen = vi.spyOn(Jira.prototype, 'reopenIssue')
      await expect(
        new GlobalFindingsJiraSync(
          jiraConfig(),
          {
            ...snowflakeConfig(),
            severities: ['CRITICAL', 'HIGH']
          },
          true
        ).sync()
      ).resolves.toMatchObject({
        results: [],
        errors: [],
        outputs: {total: 0, updates: '', jql: ''}
      })
      expect(close).not.toHaveBeenCalled()
      expect(create).not.toHaveBeenCalled()
      expect(update).not.toHaveBeenCalled()
      expect(reopen).not.toHaveBeenCalled()
    }
  )

  it.each(['HIGH', 'MEDIUM', 'INFORMATIONAL'])(
    'creates only selected %s findings',
    async severity => {
      vi.spyOn(
        SnowflakeFindings.prototype,
        'getOpenFindings'
      ).mockResolvedValue([
        finding({findingId: 'selected', normalizedSeverity: severity}),
        finding({findingId: 'excluded', normalizedSeverity: 'LOW'})
      ])
      vi.spyOn(
        Jira.prototype,
        'getAllManagedIssuesInJiraProject'
      ).mockResolvedValue([])
      const create = vi
        .spyOn(Jira.prototype, 'createSnowflakeIssue')
        .mockImplementation(async issue => ({
          id: '1',
          key: 'MACFC-1',
          webUrl: '',
          fields: issue.fields
        }))
      await new GlobalFindingsJiraSync(
        jiraConfig({jiraLinkIdOnCreation: undefined}),
        {
          ...snowflakeConfig(),
          severities: [severity === 'INFORMATIONAL' ? 'INFO' : severity]
        },
        false
      ).sync()
      expect(create).toHaveBeenCalledTimes(1)
      expect(create.mock.calls[0][0].fields.labels).toContain(
        findingIdentityLabel(finding({findingId: 'selected'}))
      )
    }
  )

  it('continues after a creation failure and retains each finding result', async () => {
    vi.spyOn(
      Jira.prototype,
      'getAllManagedIssuesInJiraProject'
    ).mockResolvedValue([])
    vi.spyOn(SnowflakeFindings.prototype, 'getOpenFindings').mockResolvedValue([
      finding(),
      finding({findingId: 'second'})
    ])
    const create = vi
      .spyOn(Jira.prototype, 'createSnowflakeIssue')
      .mockRejectedValueOnce(new Error('Response data: required field'))
      .mockResolvedValueOnce({
        id: '2',
        key: 'MACFC-2',
        fields: {summary: ''},
        webUrl: 'https://sfji.atlassian.net/browse/MACFC-2'
      })
    const sync = new GlobalFindingsJiraSync(
      jiraConfig({jiraLinkIdOnCreation: undefined}),
      snowflakeConfig(),
      false
    )
    const result = await sync.sync()
    expect(result.outputs).toMatchObject({
      updates: '',
      jql: '',
      total: 1,
      created: 1,
      'create-issue-errors': 1
    })
    expect(result.errors).toHaveLength(1)
    expect(create).toHaveBeenCalledTimes(2)
    expect(result.results).toEqual([
      expect.objectContaining({
        action: 'failed',
        identity: findingIdentityLabel(finding()),
        error: 'Response data: required field'
      }),
      expect.objectContaining({
        action: 'created',
        identity: findingIdentityLabel(finding({findingId: 'second'}))
      })
    ])
  })

  it('retains successful creation and repairs a failed link on a later run', async () => {
    const source = finding()
    const search = vi
      .spyOn(Jira.prototype, 'getAllManagedIssuesInJiraProject')
      .mockResolvedValue([])
    vi.spyOn(SnowflakeFindings.prototype, 'getOpenFindings').mockResolvedValue([
      source
    ])
    const created = {
      id: '3',
      key: 'MACFC-3',
      webUrl: 'https://sfji.atlassian.net/browse/MACFC-3',
      fields: {summary: 'Created', labels: [findingIdentityLabel(source)]}
    }
    const create = vi
      .spyOn(Jira.prototype, 'createSnowflakeIssue')
      .mockResolvedValue(created)
    vi.spyOn(Jira.prototype, 'linkIssues').mockRejectedValueOnce(
      new Error('Response data: link denied')
    )
    const repair = vi
      .spyOn(Jira.prototype, 'ensureSnowflakeIssueLink')
      .mockResolvedValue()
    const sync = new GlobalFindingsJiraSync(
      jiraConfig(),
      snowflakeConfig(),
      false
    )
    const result = await sync.sync()
    expect(result.results[0]).toMatchObject({
      action: 'created',
      webUrl: created.webUrl,
      followUpErrors: ['Response data: link denied']
    })
    expect(result.outputs).toMatchObject({
      total: 1,
      created: 1,
      'create-issue-errors': 0,
      'link-issue-errors-on-creation': 1
    })
    search.mockResolvedValue([created])
    vi.mocked(Jira.prototype.getSnowflakeIssue).mockResolvedValue(created)
    await sync.sync()
    expect(create).toHaveBeenCalledTimes(1)
    expect(repair).toHaveBeenCalledWith(
      'MACFC-3',
      'MACFC-1',
      'Relates',
      'inward'
    )
  })

  it('does not discover priorities when there are no CRITICAL findings', async () => {
    vi.spyOn(
      Jira.prototype,
      'getAllManagedIssuesInJiraProject'
    ).mockResolvedValue([])
    vi.spyOn(SnowflakeFindings.prototype, 'getOpenFindings').mockResolvedValue(
      []
    )
    await new GlobalFindingsJiraSync(
      jiraConfig(),
      snowflakeConfig(),
      false
    ).sync()
    expect(Jira.prototype.getSnowflakeProjectPriorities).not.toHaveBeenCalled()
  })

  it.each([
    [['Highest', 'Critical'], undefined, 'Critical'],
    [['Highest', 'Medium'], undefined, 'Highest'],
    [['HIGHEST'], undefined, 'HIGHEST'],
    [['Critical', 'Highest'], '{"CRITICAL":"Urgent"}', 'Urgent']
  ])(
    'selects the critical priority from %j with override %s',
    async (available, mapping, expected) => {
      vi.mocked(Jira.prototype.getSnowflakeProjectPriorities).mockResolvedValue(
        available as string[]
      )
      vi.spyOn(
        Jira.prototype,
        'getAllManagedIssuesInJiraProject'
      ).mockResolvedValue([])
      const source = finding({normalizedSeverity: 'CRITICAL'})
      vi.spyOn(
        SnowflakeFindings.prototype,
        'getOpenFindings'
      ).mockResolvedValue([source, {...source, findingId: 'another'}])
      const create = vi
        .spyOn(Jira.prototype, 'createSnowflakeIssue')
        .mockResolvedValue({
          id: '1',
          key: 'KAN-1',
          webUrl: '',
          fields: {summary: ''}
        })
      vi.spyOn(Jira.prototype, 'linkIssues').mockResolvedValue()
      await new GlobalFindingsJiraSync(
        jiraConfig({jiraPriorityMap: mapping as string | undefined}),
        snowflakeConfig(),
        false
      ).sync()
      expect(create).toHaveBeenCalledTimes(2)
      for (const [issue] of create.mock.calls)
        expect(issue.fields.priority).toEqual({name: expected})
      expect(
        Jira.prototype.getSnowflakeProjectPriorities
      ).toHaveBeenCalledTimes(mapping ? 0 : 1)
    }
  )

  it.each(['missing', 'lookup failure'])(
    'aborts before mutations when critical priority discovery has %s',
    async mode => {
      const source = finding({normalizedSeverity: 'CRITICAL'})
      vi.spyOn(
        SnowflakeFindings.prototype,
        'getOpenFindings'
      ).mockResolvedValue([source])
      vi.spyOn(
        Jira.prototype,
        'getAllManagedIssuesInJiraProject'
      ).mockResolvedValue([
        {
          id: '2',
          key: 'KAN-2',
          webUrl: '',
          fields: {
            summary: 'Missing finding',
            labels: ['global-finding-missing']
          }
        }
      ])
      const close = vi.spyOn(Jira.prototype, 'closeIssue')
      const create = vi.spyOn(Jira.prototype, 'createSnowflakeIssue')
      const update = vi.spyOn(Jira.prototype, 'updateSnowflakeIssue')
      if (mode === 'missing')
        vi.mocked(
          Jira.prototype.getSnowflakeProjectPriorities
        ).mockResolvedValue(['High', 'Medium'])
      else
        vi.mocked(
          Jira.prototype.getSnowflakeProjectPriorities
        ).mockRejectedValue(new Error('Priority lookup denied'))
      await expect(
        new GlobalFindingsJiraSync(jiraConfig(), snowflakeConfig(), true).sync()
      ).rejects.toThrow(
        mode === 'missing'
          ? 'Neither Critical nor Highest'
          : 'Priority lookup denied'
      )
      expect(close).not.toHaveBeenCalled()
      expect(create).not.toHaveBeenCalled()
      expect(update).not.toHaveBeenCalled()
    }
  )

  it('rejects unsupported system fields while allowing the configured epic parent', () => {
    expect(
      () =>
        new GlobalFindingsJiraSync(
          jiraConfig(),
          {...snowflakeConfig(), customJiraFields: {summary: 'Override'}},
          false
        )
    ).toThrow('customfield_<id> keys or parent: summary')
  })

  it('refreshes a matched ticket once and never creates a replacement on update failure', async () => {
    const source = finding({
      toolName: 'KUBEBENCH',
      normalizedSeverity: 'CRITICAL'
    })
    let issue: SnowflakeIssue = {
      id: '30',
      key: 'SCRUM-30',
      webUrl: '',
      fields: {
        summary: 'Old title',
        description: {
          type: 'doc',
          version: 1,
          content: [
            {
              type: 'paragraph',
              content: [{type: 'text', text: 'Keep analyst notes'}]
            }
          ]
        },
        labels: [findingIdentityLabel(source), 'human-label'],
        created: '2026-10-01T00:00:00Z'
      }
    }
    vi.spyOn(
      Jira.prototype,
      'getAllManagedIssuesInJiraProject'
    ).mockImplementation(async () => [issue])
    vi.mocked(Jira.prototype.getSnowflakeIssue).mockImplementation(
      async () => issue
    )
    vi.spyOn(SnowflakeFindings.prototype, 'getOpenFindings').mockImplementation(
      async () => [source]
    )
    const create = vi.spyOn(Jira.prototype, 'createSnowflakeIssue')
    const update = vi
      .spyOn(Jira.prototype, 'updateSnowflakeIssue')
      .mockImplementation(async (_key, patch) => {
        const labels = new Set(issue.fields.labels)
        for (const op of patch.update?.labels ?? []) {
          if ('add' in op) labels.add(op.add)
          else labels.delete(op.remove)
        }
        issue = {
          ...issue,
          fields: {...issue.fields, ...patch.fields, labels: [...labels]},
          properties: Object.fromEntries(
            patch.properties.map(p => [p.key, p.value])
          )
        }
      })
    const sync = new GlobalFindingsJiraSync(
      jiraConfig(),
      snowflakeConfig(),
      false
    )
    const first = await sync.sync()
    expect(first.outputs).toMatchObject({total: 1, created: 0, closed: 0})
    expect(update).toHaveBeenCalledTimes(1)
    expect(issue.fields.priority).toEqual({name: 'Critical'})
    const date = issue.fields.duedate
    expect((await sync.sync()).outputs).toMatchObject({
      total: 0,
      updates: '',
      jql: ''
    })
    expect(update).toHaveBeenCalledTimes(1)
    vi.mocked(Jira.prototype.getSnowflakeProjectPriorities).mockResolvedValue([
      'Highest',
      'High',
      'Medium'
    ])
    await sync.sync()
    expect(issue.fields.priority).toEqual({name: 'Highest'})
    expect(update).toHaveBeenCalledTimes(2)
    await sync.sync()
    expect(update).toHaveBeenCalledTimes(2)
    const remapped = new GlobalFindingsJiraSync(
      jiraConfig({jiraPriorityMap: '{"CRITICAL":"High"}'}),
      snowflakeConfig(),
      false
    )
    await remapped.sync()
    expect(issue.fields.priority).toEqual({name: 'High'})
    expect(update).toHaveBeenCalledTimes(3)
    await remapped.sync()
    expect(update).toHaveBeenCalledTimes(3)
    expect(issue.fields.labels).toContain('human-label')
    expect(issue.fields.labels).toContain(findingIdentityLabel(source))
    expect(JSON.stringify(issue.fields.description)).toContain(
      'Keep analyst notes'
    )
    expect(issue.fields.duedate).toBe(date)
    source.rawFinding = {TITLE: 'Updated source title'}
    update.mockRejectedValueOnce(new Error('Jira update denied'))
    const failed = await sync.sync()
    expect(failed.errors.join()).toContain('Jira update denied')
    expect(failed.outputs).toMatchObject({total: 0, 'create-issue-errors': 0})
    expect(create).not.toHaveBeenCalled()
  })

  it('applies configured labels and links newly created issues', async () => {
    vi.spyOn(
      Jira.prototype,
      'getAllManagedIssuesInJiraProject'
    ).mockResolvedValue([])
    vi.spyOn(SnowflakeFindings.prototype, 'getOpenFindings').mockResolvedValue([
      finding({toolName: 'KUBEBENCH', normalizedSeverity: 'CRITICAL'})
    ])
    const createIssue = vi
      .spyOn(Jira.prototype, 'createSnowflakeIssue')
      .mockImplementation(async (issue: NewIssueData) => ({
        id: '10001',
        key: 'MACFC-3',
        fields: issue.fields,
        webUrl: 'https://sfji.atlassian.net/browse/MACFC-3'
      }))
    const linkIssues = vi
      .spyOn(Jira.prototype, 'linkIssues')
      .mockResolvedValue()

    await new GlobalFindingsJiraSync(
      jiraConfig({jiraPriorityMap: '{"CRITICAL":"Highest"}'}),
      {...snowflakeConfig(), customJiraFields: {parent: {key: 'KAN-5'}}},
      false
    ).sync()

    const created = createIssue.mock.calls[0][0]
    expect(created.fields.priority).toEqual({name: 'Highest'})
    expect(created.fields.parent).toEqual({key: 'KAN-5'})
    expect(created.fields.labels).toEqual(
      expect.arrayContaining([
        'global-security-findings',
        'snowflake-findings',
        'CRITICAL',
        'configured-KUBEBENCH',
        'team-label',
        'another-label'
      ])
    )
    expect(created.fields.labels).not.toContain('security-hub')
    expect(linkIssues).toHaveBeenCalledWith(
      'MACFC-3',
      'MACFC-1',
      'Relates',
      'inward'
    )
  })

  it('applies closure linking only to missing managed identities', async () => {
    vi.spyOn(
      Jira.prototype,
      'getAllManagedIssuesInJiraProject'
    ).mockResolvedValue([
      {
        id: '10002',
        key: 'MACFC-4',
        fields: {
          summary: 'stale',
          labels: ['global-finding-stale']
        },
        webUrl: 'https://sfji.atlassian.net/browse/MACFC-4'
      }
    ])
    vi.spyOn(SnowflakeFindings.prototype, 'getOpenFindings').mockResolvedValue(
      []
    )
    const closeIssue = vi
      .spyOn(Jira.prototype, 'closeIssue')
      .mockResolvedValue()
    vi.spyOn(Jira.prototype, 'addCommentToIssueById').mockResolvedValue()
    const linkIssues = vi
      .spyOn(Jira.prototype, 'linkIssues')
      .mockResolvedValue()

    await new GlobalFindingsJiraSync(
      jiraConfig(),
      snowflakeConfig(),
      true
    ).sync()

    expect(closeIssue).toHaveBeenCalledWith('MACFC-4')
    expect(linkIssues).toHaveBeenCalledWith(
      'MACFC-4',
      'MACFC-2',
      'Blocks',
      'outward'
    )
  })

  it('optionally reconciles watchers on an existing active managed ticket', async () => {
    const active = finding({toolName: 'KUBEBENCH'})
    vi.spyOn(
      Jira.prototype,
      'getAllManagedIssuesInJiraProject'
    ).mockResolvedValue([
      {
        id: '30',
        key: 'SCRUM-30',
        fields: {summary: 'Existing', labels: [findingIdentityLabel(active)]},
        webUrl: 'https://sfji.atlassian.net/browse/SCRUM-30'
      }
    ])
    vi.spyOn(SnowflakeFindings.prototype, 'getOpenFindings').mockResolvedValue([
      active
    ])
    const reconcile = vi
      .spyOn(Jira.prototype, 'reconcileSnowflakeWatchers')
      .mockResolvedValue()
    const create = vi.spyOn(Jira.prototype, 'createSnowflakeIssue')

    await new GlobalFindingsJiraSync(
      jiraConfig({
        jiraReconcileWatchers: true,
        jiraWatchers: 'watcher@example.com'
      }),
      snowflakeConfig(),
      false
    ).sync()

    expect(reconcile).toHaveBeenCalledWith('SCRUM-30')
    expect(create).not.toHaveBeenCalled()
  })

  it('reopens a matching closed ticket instead of creating another', async () => {
    const active = finding({toolName: 'KUBEBENCH'})
    const search = vi
      .spyOn(Jira.prototype, 'getAllManagedIssuesInJiraProject')
      .mockResolvedValue([
        {
          id: '30',
          key: 'SCRUM-30',
          webUrl: 'https://sfji.atlassian.net/browse/SCRUM-30',
          fields: {
            summary: 'Previous finding',
            labels: [findingIdentityLabel(active)],
            status: {statusCategory: {key: 'done'}},
            resolution: {name: 'Done'}
          }
        }
      ])
    vi.spyOn(SnowflakeFindings.prototype, 'getOpenFindings').mockResolvedValue([
      active
    ])
    const reopen = vi.spyOn(Jira.prototype, 'reopenIssue').mockResolvedValue()
    const create = vi.spyOn(Jira.prototype, 'createSnowflakeIssue')

    const result = await new GlobalFindingsJiraSync(
      jiraConfig({jiraReopenTransition: 'To Do'}),
      snowflakeConfig(),
      false
    ).sync()

    expect(result.outputs).toMatchObject({
      total: 1,
      created: 0,
      closed: 0,
      updates: ''
    })
    expect(decodeURIComponent(result.outputs.jql)).toContain(
      'issueKey in (SCRUM-30)'
    )
    expect(search).toHaveBeenCalledWith(expect.any(Array), true)
    expect(reopen).toHaveBeenCalledWith('SCRUM-30', 'To Do')
    expect(create).not.toHaveBeenCalled()
  })

  it('does not create a replacement if reopening fails', async () => {
    const active = finding({toolName: 'KUBEBENCH'})
    vi.spyOn(
      Jira.prototype,
      'getAllManagedIssuesInJiraProject'
    ).mockResolvedValue([
      {
        id: '30',
        key: 'SCRUM-30',
        webUrl: '',
        fields: {
          summary: 'Previous finding',
          labels: [findingIdentityLabel(active)],
          status: {statusCategory: {key: 'done'}}
        }
      }
    ])
    vi.spyOn(SnowflakeFindings.prototype, 'getOpenFindings').mockResolvedValue([
      active
    ])
    vi.spyOn(Jira.prototype, 'reopenIssue').mockRejectedValue(
      new Error('Transition missing')
    )
    const create = vi.spyOn(Jira.prototype, 'createSnowflakeIssue')

    const result = await new GlobalFindingsJiraSync(
      jiraConfig(),
      snowflakeConfig(),
      false
    ).sync()
    expect(result.errors.join()).toContain('Transition missing')
    expect(result.outputs).toMatchObject({total: 0, 'create-issue-errors': 0})
    expect(create).not.toHaveBeenCalled()
  })

  it('keeps the active ticket when a duplicate closed ticket has the same identity', async () => {
    const active = finding({toolName: 'KUBEBENCH'})
    const identity = findingIdentityLabel(active)
    vi.spyOn(
      Jira.prototype,
      'getAllManagedIssuesInJiraProject'
    ).mockResolvedValue([
      {
        id: '30',
        key: 'SCRUM-30',
        webUrl: '',
        fields: {
          summary: 'Closed',
          labels: [identity],
          status: {statusCategory: {key: 'done'}}
        }
      },
      {
        id: '31',
        key: 'SCRUM-31',
        webUrl: '',
        fields: {
          summary: 'Active',
          labels: [identity],
          status: {statusCategory: {key: 'new'}}
        }
      }
    ])
    vi.spyOn(SnowflakeFindings.prototype, 'getOpenFindings').mockResolvedValue([
      active
    ])
    const reopen = vi.spyOn(Jira.prototype, 'reopenIssue')
    const create = vi.spyOn(Jira.prototype, 'createSnowflakeIssue')
    const warning = vi.spyOn(console, 'warn').mockImplementation(() => {})

    await new GlobalFindingsJiraSync(
      jiraConfig(),
      snowflakeConfig(),
      false
    ).sync()
    expect(reopen).not.toHaveBeenCalled()
    expect(create).not.toHaveBeenCalled()
    expect(warning).toHaveBeenCalledWith(
      expect.stringContaining('SCRUM-30, SCRUM-31')
    )
  })

  it('does not close a previously closed ticket again', async () => {
    vi.spyOn(
      Jira.prototype,
      'getAllManagedIssuesInJiraProject'
    ).mockResolvedValue([
      {
        id: '30',
        key: 'SCRUM-30',
        webUrl: '',
        fields: {
          summary: 'Previous finding',
          labels: ['global-finding-old'],
          status: {statusCategory: {key: 'done'}}
        }
      }
    ])
    vi.spyOn(SnowflakeFindings.prototype, 'getOpenFindings').mockResolvedValue(
      []
    )
    const close = vi.spyOn(Jira.prototype, 'closeIssue')

    await new GlobalFindingsJiraSync(
      jiraConfig(),
      snowflakeConfig(),
      true
    ).sync()
    expect(close).not.toHaveBeenCalled()
  })
})
