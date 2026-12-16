import * as core from '@actions/core'
import {afterEach, expect, it, vi} from 'vitest'
import {Jira} from '../libs/jira-lib'
import {SnowflakeFindings} from '../libs/snowflake-lib'

vi.mock('@actions/core', () => ({
  getInput: vi.fn(),
  info: vi.fn(),
  setOutput: vi.fn(),
  setFailed: vi.fn()
}))

afterEach(() => vi.restoreAllMocks())

it('publishes all declared outputs before failing a partially successful Snowflake step', async () => {
  const config: Record<string, string> = {
    'finding-source': 'snowflake',
    'jira-base-uri': 'https://jira.example.org',
    'jira-username': 'user',
    'jira-token': 'token',
    'jira-project-key': 'SDL2',
    'auto-close': 'true',
    'jira-link-id-on-creation': 'SDL2-3',
    'jira-link-id-on-closure': 'SDL2-4',
    'snowflake-account': 'account',
    'snowflake-private-key': 'test-key',
    'snowflake-username': 'user',
    'snowflake-warehouse': 'warehouse',
    'snowflake-fisma-ids': 'TEST'
  }
  vi.mocked(core.getInput).mockImplementation(name => config[name] ?? '')
  const existing = {
    id: '1',
    key: 'SDL2-1',
    fields: {summary: 'Close me', labels: ['global-finding-old']},
    webUrl: 'https://jira.example.org/browse/SDL2-1'
  }
  vi.spyOn(
    Jira.prototype,
    'getAllManagedIssuesInJiraProject'
  ).mockResolvedValue([existing])
  const finding = {
    fismaId: 'TEST',
    fismaAcronym: 'Test',
    resourceId: 'r',
    findingId: 'f1',
    toolName: 'TRIVY',
    status: 'OPEN',
    severity: 'HIGH',
    normalizedSeverity: 'HIGH',
    severityScore: 3,
    findingAge: 0,
    rawFinding: {}
  }
  vi.spyOn(SnowflakeFindings.prototype, 'getOpenFindings').mockResolvedValue([
    finding,
    {...finding, findingId: 'f2'}
  ])
  vi.spyOn(Jira.prototype, 'prepareSnowflakeFields').mockImplementation(
    async issue => issue
  )
  vi.spyOn(Jira.prototype, 'createSnowflakeIssue')
    .mockRejectedValueOnce(new Error('create denied'))
    .mockResolvedValueOnce({
      ...existing,
      key: 'SDL2-2',
      webUrl: 'https://jira.example.org/browse/SDL2-2'
    })
  vi.spyOn(Jira.prototype, 'closeIssue').mockResolvedValue()
  vi.spyOn(Jira.prototype, 'addCommentToIssueById').mockResolvedValue()
  vi.spyOn(Jira.prototype, 'linkIssues').mockRejectedValue(
    new Error('link denied')
  )

  await import('../index')
  await vi.waitFor(() =>
    expect(core.setFailed).toHaveBeenCalledWith(
      expect.stringContaining('create denied')
    )
  )
  expect(Object.fromEntries(vi.mocked(core.setOutput).mock.calls)).toEqual({
    total: 2,
    created: 1,
    closed: 1,
    updates: 'https://jira.example.org/browse/SDL2-2',
    jql:
      'https://jira.example.org/issues/?jql=' +
      encodeURIComponent('issueKey in (SDL2-1,SDL2-2)'),
    'create-issue-errors': 1,
    'link-issue-errors-on-creation': 1,
    'link-issue-errors-on-closure': 1
  })
  expect(
    Math.max(...vi.mocked(core.setOutput).mock.invocationCallOrder)
  ).toBeLessThan(vi.mocked(core.setFailed).mock.invocationCallOrder[0])
})
