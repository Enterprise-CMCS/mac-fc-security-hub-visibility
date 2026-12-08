import {afterEach, describe, expect, it, vi} from 'vitest'
import {AxiosError, AxiosInstance, InternalAxiosRequestConfig} from 'axios'
import {
  Jira,
  JiraConfig,
  NewIssueData,
  resolveJiraApiVersion
} from '../libs/jira-lib'

function jiraConfig(overrides: Partial<JiraConfig> = {}): JiraConfig {
  return {
    jiraBaseURI: 'https://sfji.atlassian.net',
    jiraUsername: 'user@example.com',
    jiraToken: 'token',
    jiraProjectKey: 'MACFC',
    jiraIgnoreStatuses: 'Done, Closed, Resolved',
    jiraAssignee: 'account-id-1',
    transitionMap: [],
    dryRunTestData: true,
    includeAllProducts: false,
    jiraApiVersion: '3',
    dueDateCritical: '10',
    dueDateHigh: '20',
    dueDateModerate: '30',
    dueDateLow: '40',
    jiraDueDateField: 'customfield_12345',
    ...overrides
  }
}

describe('Snowflake project priorities', () => {
  afterEach(() => vi.restoreAllMocks())

  it('resolves the Cloud project ID and reads every project-filtered priority page', async () => {
    const jira = new Jira(jiraConfig())
    const client = (jira as unknown as {axiosInstance: AxiosInstance})
      .axiosInstance
    const get = vi
      .spyOn(client, 'get')
      .mockResolvedValueOnce({data: {id: '10001'}})
      .mockResolvedValueOnce({
        data: {values: [{name: 'Highest'}], isLast: false, total: 2}
      })
      .mockResolvedValueOnce({
        data: {values: [{name: 'Critical'}], isLast: true, total: 2}
      })
    expect(await jira.getSnowflakeProjectPriorities()).toEqual([
      'Highest',
      'Critical'
    ])
    expect(get).toHaveBeenNthCalledWith(1, '/rest/api/3/project/MACFC')
    expect(get).toHaveBeenNthCalledWith(2, '/rest/api/3/priority/search', {
      params: {projectId: '10001', startAt: 0, maxResults: 100}
    })
    expect(get).toHaveBeenNthCalledWith(3, '/rest/api/3/priority/search', {
      params: {projectId: '10001', startAt: 1, maxResults: 100}
    })
  })

  it('uses Task creation metadata for Enterprise project priorities', async () => {
    const jira = new Jira(
      jiraConfig({jiraBaseURI: 'https://jira.example.org', jiraApiVersion: '2'})
    )
    const client = (jira as unknown as {axiosInstance: AxiosInstance})
      .axiosInstance
    const get = vi.spyOn(client, 'get').mockResolvedValue({
      data: {
        projects: [
          {
            key: 'MACFC',
            issuetypes: [
              {
                name: 'Task',
                fields: {priority: {allowedValues: [{name: 'Critical'}]}}
              }
            ]
          }
        ]
      }
    })
    expect(await jira.getSnowflakeProjectPriorities()).toEqual(['Critical'])
    expect(get).toHaveBeenCalledWith('/rest/api/2/issue/createmeta', {
      params: {
        projectKeys: 'MACFC',
        issuetypeNames: 'Task',
        expand: 'projects.issuetypes.fields'
      }
    })
  })

  it('reports lookup failures without assuming any priority is available', async () => {
    const jira = new Jira(jiraConfig())
    const client = (jira as unknown as {axiosInstance: AxiosInstance})
      .axiosInstance
    vi.spyOn(client, 'get').mockRejectedValue(new Error('Access denied'))
    await expect(jira.getSnowflakeProjectPriorities()).rejects.toThrow(
      'Unable to discover priorities for Jira project MACFC: Access denied'
    )
  })

  it('rejects an incomplete page rather than silently missing Critical', async () => {
    const jira = new Jira(jiraConfig())
    const client = (jira as unknown as {axiosInstance: AxiosInstance})
      .axiosInstance
    vi.spyOn(client, 'get')
      .mockResolvedValueOnce({data: {id: '10001'}})
      .mockResolvedValueOnce({data: {values: [], isLast: false, total: 2}})
    await expect(jira.getSnowflakeProjectPriorities()).rejects.toThrow(
      'pagination did not advance'
    )
  })
})

describe('Jira API version resolution', () => {
  it('forces Atlassian Cloud onto the supported v3 API', () => {
    expect(resolveJiraApiVersion('https://sfji.atlassian.net', '2')).toBe('3')
    expect(resolveJiraApiVersion('https://sfji.atlassian.net/', '3')).toBe('3')
  })

  it('preserves configured API versions for non-Cloud Jira servers', () => {
    expect(resolveJiraApiVersion('https://jiraent.cms.gov', '2')).toBe('2')
  })

  it('does not classify lookalike hosts as Atlassian Cloud', () => {
    expect(
      resolveJiraApiVersion('https://atlassian.net.example.com', '2')
    ).toBe('2')
  })
})

describe('Snowflake-compatible Jira creation settings', () => {
  afterEach(() => {
    vi.useRealTimers()
    vi.restoreAllMocks()
  })

  it('uses accountId for a Snowflake Jira Cloud assignee when requested', async () => {
    const issue: NewIssueData = {
      fields: {
        summary: 'Finding',
        description: 'Description',
        labels: ['HIGH']
      }
    }

    await new Jira(jiraConfig({jiraAssigneeUseAccountId: true})).createNewIssue(
      issue
    )

    expect(issue.fields.assignee).toEqual({accountId: 'account-id-1'})
  })

  it('preserves the existing Security Hub assignee shape by default', async () => {
    const issue: NewIssueData = {
      fields: {
        summary: 'Finding',
        description: 'Description',
        labels: ['HIGH']
      }
    }

    await new Jira(jiraConfig()).createNewIssue(issue)

    expect(issue.fields.assignee).toEqual({name: 'account-id-1'})
  })

  it('uses the plain severity label for the configured due-date field', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-10-05T12:00:00Z'))
    const issue: NewIssueData = {
      fields: {
        summary: 'Critical finding',
        description: 'Description',
        labels: ['severity-critical', 'CRITICAL']
      }
    }

    await new Jira(jiraConfig({jiraAssignee: undefined})).createNewIssue(issue)

    expect(issue.fields.duedate).toBe('2026-10-15')
    expect(issue.fields.customfield_12345).toBe('2026-10-15')
  })
})

describe('Snowflake watcher recovery', () => {
  afterEach(() => {
    vi.useRealTimers()
    vi.restoreAllMocks()
  })

  it('retries watcher 404s after 1, 2, and 4 seconds without repeating creation', async () => {
    vi.useFakeTimers()
    const jira = new Jira(
      jiraConfig({
        dryRunTestData: false,
        jiraWatchers: 'watcher@example.com',
        jiraWatcherRecovery: true
      })
    )
    const client = (jira as unknown as {axiosInstance: AxiosInstance})
      .axiosInstance
    const notFound = new AxiosError(
      'Not found',
      'ERR_BAD_REQUEST',
      undefined,
      undefined,
      {
        status: 404,
        statusText: 'Not Found',
        headers: {},
        config: {} as InternalAxiosRequestConfig,
        data: {}
      }
    )
    const post = vi
      .spyOn(client, 'post')
      .mockImplementation(async (url: string) => {
        if (url.endsWith('/issue')) return {data: {key: 'SCRUM-30', id: '30'}}
        if (
          url.endsWith('/watchers') &&
          post.mock.calls.filter(([path]) => path.endsWith('/watchers'))
            .length <= 3
        )
          throw notFound
        return {data: {}}
      })
    vi.spyOn(jira, 'getCurrentUser').mockResolvedValue({
      name: 'creator',
      accountId: 'creator-id'
    })
    vi.spyOn(client, 'delete').mockResolvedValue({})
    vi.spyOn(client, 'get').mockResolvedValue({
      data: [{accountId: 'watcher-id', emailAddress: 'watcher@example.com'}]
    })
    const pending = jira.createNewIssue({fields: {summary: 'Finding'}})
    await vi.advanceTimersByTimeAsync(7000)
    await expect(pending).resolves.toMatchObject({key: 'SCRUM-30'})
    expect(
      post.mock.calls.filter(([url]) => url.endsWith('/issue'))
    ).toHaveLength(1)
    expect(
      post.mock.calls.filter(([url]) => url.endsWith('/watchers'))
    ).toHaveLength(4)
  })

  it('keeps an explicitly configured authenticated watcher', async () => {
    const jira = new Jira(
      jiraConfig({
        dryRunTestData: false,
        jiraWatchers: 'creator@example.com',
        jiraWatcherRecovery: true
      })
    )
    const client = (jira as unknown as {axiosInstance: AxiosInstance})
      .axiosInstance
    vi.spyOn(jira, 'getCurrentUser').mockResolvedValue({
      accountId: 'creator-id',
      emailAddress: 'creator@example.com'
    })
    const remove = vi.spyOn(client, 'delete')
    await jira.removeCurrentUserAsWatcher('SCRUM-30')
    expect(remove).not.toHaveBeenCalled()
  })

  it('warns with the created issue when watcher setup fails', async () => {
    const jira = new Jira(
      jiraConfig({
        dryRunTestData: false,
        jiraWatchers: 'watcher@example.com',
        jiraWatcherRecovery: true
      })
    )
    const client = (jira as unknown as {axiosInstance: AxiosInstance})
      .axiosInstance
    vi.spyOn(client, 'post').mockResolvedValue({
      data: {key: 'SCRUM-30', id: '30'}
    })
    vi.spyOn(jira, 'removeCurrentUserAsWatcher').mockRejectedValue(
      new Error('watcher failure')
    )
    const warning = vi.spyOn(console, 'warn').mockImplementation(() => {})
    await expect(
      jira.createNewIssue({fields: {summary: 'Finding'}})
    ).resolves.toMatchObject({key: 'SCRUM-30'})
    expect(warning).toHaveBeenCalledWith(
      expect.stringContaining(
        'Issue SCRUM-30 was created, but watcher setup failed'
      )
    )
  })

  it('never retries an issue creation request after a network failure', async () => {
    const jira = new Jira(
      jiraConfig({dryRunTestData: false, jiraWatcherRecovery: true})
    )
    const client = (jira as unknown as {axiosInstance: AxiosInstance})
      .axiosInstance
    const adapter = vi.fn(async (config: InternalAxiosRequestConfig) => {
      throw new AxiosError('Connection reset', 'ECONNRESET', config)
    })
    client.defaults.adapter = adapter

    await expect(
      jira.createNewIssue({fields: {summary: 'Finding'}})
    ).rejects.toThrow()
    expect(adapter).toHaveBeenCalledTimes(1)
  })
})

describe('Snowflake Jira reopening', () => {
  afterEach(() => vi.restoreAllMocks())

  it('searches managed identities across ignored statuses when requested', async () => {
    const jira = new Jira(jiraConfig({dryRunTestData: false}))
    const client = (jira as unknown as {axiosInstance: AxiosInstance})
      .axiosInstance
    const search = vi.spyOn(client, 'post').mockResolvedValue({
      data: {issues: [], nextPageToken: null}
    })
    await jira.getAllManagedIssuesInJiraProject(
      ['global-security-findings', 'snowflake-findings'],
      true
    )
    expect(search.mock.calls[0][1].jql).not.toContain('status not in')
  })

  it('checks that the configured transition exists before reopening', async () => {
    const jira = new Jira(jiraConfig({dryRunTestData: false}))
    const client = (jira as unknown as {axiosInstance: AxiosInstance})
      .axiosInstance
    vi.spyOn(jira, 'getIssueTransitions').mockResolvedValue([
      {id: '1', name: 'Close'}
    ])
    const post = vi.spyOn(client, 'post')

    await expect(jira.reopenIssue('SCRUM-30', 'Reopen Issue')).rejects.toThrow(
      "transition 'Reopen Issue' is not available"
    )
    expect(post).not.toHaveBeenCalled()
  })

  it('rejects a closed issue without a configured reopen transition', async () => {
    const jira = new Jira(jiraConfig({dryRunTestData: false}))
    const transitions = vi.spyOn(jira, 'getIssueTransitions')
    await expect(jira.reopenIssue('SCRUM-30', ' ')).rejects.toThrow(
      'jira-reopen-transition is not configured'
    )
    expect(transitions).not.toHaveBeenCalled()
  })

  it('uses the available transition and verifies active unresolved state', async () => {
    const jira = new Jira(jiraConfig({dryRunTestData: false}))
    const client = (jira as unknown as {axiosInstance: AxiosInstance})
      .axiosInstance
    vi.spyOn(jira, 'getIssueTransitions').mockResolvedValue([
      {id: '11', name: 'To Do', to: {statusCategory: {key: 'new'}}}
    ])
    const post = vi.spyOn(client, 'post').mockResolvedValue({data: {}})
    vi.spyOn(jira, 'getIssue').mockResolvedValue({
      id: '30',
      key: 'SCRUM-30',
      webUrl: '',
      fields: {
        summary: 'Finding',
        status: {statusCategory: {key: 'new'}},
        resolution: null
      }
    })

    await jira.reopenIssue('SCRUM-30', ' to do ')
    expect(post).toHaveBeenCalledWith(
      '/rest/api/3/issue/SCRUM-30/transitions',
      {transition: {id: '11'}}
    )
  })

  it('rejects a transition whose destination is still Done', async () => {
    const jira = new Jira(jiraConfig({dryRunTestData: false}))
    const client = (jira as unknown as {axiosInstance: AxiosInstance})
      .axiosInstance
    vi.spyOn(jira, 'getIssueTransitions').mockResolvedValue([
      {id: '31', name: 'Done', to: {statusCategory: {key: 'done'}}}
    ])
    const post = vi.spyOn(client, 'post')

    await expect(jira.reopenIssue('SCRUM-30', 'Done')).rejects.toThrow(
      'does not lead to a confirmed active status'
    )
    expect(post).not.toHaveBeenCalled()
  })

  it('rejects a transition that leaves Jira resolved', async () => {
    const jira = new Jira(jiraConfig({dryRunTestData: false}))
    const client = (jira as unknown as {axiosInstance: AxiosInstance})
      .axiosInstance
    vi.spyOn(jira, 'getIssueTransitions').mockResolvedValue([
      {id: '11', name: 'To Do', to: {statusCategory: {key: 'new'}}}
    ])
    vi.spyOn(client, 'post').mockResolvedValue({data: {}})
    vi.spyOn(jira, 'getIssue').mockResolvedValue({
      id: '30',
      key: 'SCRUM-30',
      webUrl: '',
      fields: {
        summary: 'Finding',
        status: {statusCategory: {key: 'new'}},
        resolution: {name: 'Done'}
      }
    })

    await expect(jira.reopenIssue('SCRUM-30', 'To Do')).rejects.toThrow(
      'did not confirm an active, unresolved status'
    )
  })
})

describe('Snowflake link recovery', () => {
  afterEach(() => vi.restoreAllMocks())

  it.each(['inward', 'outward'])(
    'checks link type, target, and %s direction before repairing',
    async direction => {
      const jira = new Jira(jiraConfig({dryRunTestData: false}))
      const client = (jira as unknown as {axiosInstance: AxiosInstance})
        .axiosInstance
      const side = direction === 'outward' ? 'inwardIssue' : 'outwardIssue'
      const get = vi
        .spyOn(client, 'get')
        .mockResolvedValueOnce({data: {fields: {issuelinks: []}}})
        .mockResolvedValueOnce({
          data: {
            fields: {
              issuelinks: [{type: {name: 'Relates'}, [side]: {key: 'MACFC-1'}}]
            }
          }
        })
      const post = vi.spyOn(client, 'post').mockResolvedValue({data: {}})
      await jira.ensureSnowflakeIssueLink(
        'MACFC-3',
        'MACFC-1',
        'Relates',
        direction
      )
      await jira.ensureSnowflakeIssueLink(
        'MACFC-3',
        'MACFC-1',
        'Relates',
        direction
      )
      expect(get).toHaveBeenCalledTimes(2)
      expect(post).toHaveBeenCalledTimes(1)
    }
  )

  it('preserves Jira response details when linking fails', async () => {
    const jira = new Jira(jiraConfig({dryRunTestData: false}))
    const client = (jira as unknown as {axiosInstance: AxiosInstance})
      .axiosInstance
    vi.spyOn(client, 'post').mockRejectedValue(
      new AxiosError(
        'Request failed',
        'ERR_BAD_REQUEST',
        undefined,
        undefined,
        {
          status: 400,
          statusText: 'Bad Request',
          headers: {},
          config: {} as InternalAxiosRequestConfig,
          data: {errors: {issuelinks: 'Link type unavailable'}}
        }
      )
    )
    await expect(jira.linkIssues('MACFC-3', 'MACFC-1')).rejects.toThrow(
      'Link type unavailable'
    )
  })

  it('refuses blind repair when links cannot be read', async () => {
    const jira = new Jira(jiraConfig({dryRunTestData: false}))
    const client = (jira as unknown as {axiosInstance: AxiosInstance})
      .axiosInstance
    vi.spyOn(client, 'get').mockResolvedValue({data: {fields: {}}})
    const post = vi.spyOn(client, 'post')
    await expect(
      jira.ensureSnowflakeIssueLink('MACFC-3', 'MACFC-1')
    ).rejects.toThrow('refusing blind link creation')
    expect(post).not.toHaveBeenCalled()
  })
})
