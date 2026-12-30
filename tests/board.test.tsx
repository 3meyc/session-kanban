import { expect, mock, test, type TestBody } from 'claude-code/testing'
import { columnSizes } from '../hooks/triage'
import { isInLanguage, keepListNumbers, markdownOf } from '../hooks/translate'

const NOW = Date.parse('2026-11-03T12:00:00Z')

const PANE = {
  plugin: 'session-kanban',
  component: 'Pane',
  requestId: 'session-kanban',
  props: {
    title: 'Sessions board',
    isFocused: false,
    bodyColumns: 140,
    placement: 'dock',
    scroll: { offset: 0, bodyRows: 40 },
    view: {},
  },
} as const

const SESSIONS = [
  { sessionId: 'local_a', title: 'Logging', branch: 'claude/logging-a1b2c3', isRunning: false, isArchived: false, lastActivityAt: '2026-11-03T11:40:00Z', group: { id: 'g1', name: 'Local tools' }, link: 'claude://x/local_a' },
  { sessionId: 'local_b', title: 'API migration', pinned: true, isRunning: false, isArchived: false, lastActivityAt: '2026-11-03T07:00:00Z', group: { id: 'g2', name: 'Backend' }, link: 'claude://x/local_b' },
  { sessionId: 'local_c', title: 'Old spike', isRunning: false, isArchived: false, lastActivityAt: '2026-10-20T07:00:00Z', group: null, link: 'claude://x/local_c' },
  { sessionId: 'local_d', title: 'Shipped thing', isRunning: false, isArchived: true, lastActivityAt: '2026-11-01T07:00:00Z', group: { id: 'g1', name: 'Local tools' }, link: 'claude://x/local_d' },
  { sessionId: 'local_e', title: 'Logging tests', startedBy: 'local_a', isRunning: false, isArchived: true, lastActivityAt: '2026-11-03T11:00:00Z', group: { id: 'g1', name: 'Local tools' }, link: 'claude://x/local_e' },
  { sessionId: 'local_r', title: 'Nightly report', isRunning: false, isArchived: false, lastActivityAt: '2026-11-03T07:02:00Z', group: null, link: 'claude://x/local_r' },
]

// The session the board runs in: list_sessions never returns it, get_session "self" does.
const CURRENT = { sessionId: 'local_s', title: 'Board work', branch: 'claude/board', isRunning: false, isArchived: false, lastActivityAt: '2026-11-03T11:55:00Z', group: null, link: 'claude://x/local_s' }

type On = Parameters<TestBody>[1]
type Engine = Parameters<TestBody>[0]

// The board's settings, in a pane of their own.
const SETTINGS = { ...PANE, requestId: 'session-kanban-settings', props: { ...PANE.props, title: 'Board settings' } } as const

// Picks a setting in the settings pane, as the person does, and closes it.
async function pick($: Engine, key: string, value: string) {
  const pane = await $.ui.mount({ ...SETTINGS, surface: 'desktop' })
  await pane.select({ key, value })
  await pane.unmount()
}

// What the settings pane shows for each key named.
async function shownSettings($: Engine, keys: string[]) {
  const pane = await $.ui.mount({ ...SETTINGS, surface: 'desktop' })
  const values = await Promise.all(keys.map(async key => (await pane.find({ key }))?.props.value))
  await pane.unmount()

  return values
}

// What the engine stamps on a typed /kanban.
const RUN_KANBAN = { command: 'kanban', args: '', origin: { kind: 'composer' }, presentation: { isFullscreen: false, columns: 140 } } as const

// `listReply` is a function where a test changes the reply between refreshes.
function engine(on: On, listReply: string | ((args: Record<string, unknown>) => string), current: object = CURRENT) {
  const calls: string[] = []
  const opens: string[] = []
  // A test empties it to start the session with no surface attached.
  const surfaces: 'desktop'[] = ['desktop']
  const clock = mock.clock(on, { now: NOW })
  on('session.surfaces', () => ({ value: [...surfaces] }))
  on('session.attach', (_, e) => ({ clientId: e.clientId }))
  on('command.register', () => ({ value: { command: 'kanban' } }))
  on('ui.open', (_, e) => {
    opens.push(e.id)
    return { value: { isPlaced: true } }
  })
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('mcp.call', (_, e) => {
    calls.push(e.tool)
    const id = String(e.args.session_id ?? '')
    const text =
      e.tool === 'list_sessions'
        ? typeof listReply === 'function' ? listReply(e.args) : listReply
        : e.tool === 'get_session' && id === 'self'
          ? JSON.stringify(current)
          : e.tool === 'get_session'
            ? JSON.stringify({ sessionId: id, createdAt: '2026-11-03T07:01:00Z', scheduledTaskId: id === 'local_r' ? 'nightly-report' : undefined })
          : 'Deleted 1 session.'

    return { value: { content: [{ type: 'text', text }], isError: false } }
  })

  return { calls, clock, opens, surfaces }
}

test('status columns, rails, routines and sub-sessions', async ($, on) => {
  const { calls, clock } = engine(on, JSON.stringify(SESSIONS))
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
  await $.command.run(RUN_KANBAN)
  await clock.advance(1)

  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  await pick($, 'layout', 'columns')
  // Nothing runs, so In progress is a rail with no title; Archived is a rail with its count.
  expect(await ui.find({ type: 'Text', text: /^In progress/ })).toBeUndefined()
  expect(await ui.find({ key: 'expand-progress' })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /^Archived/ })).toBeUndefined()
  expect((await ui.find({ type: 'Text', text: /^2$/ }))?.text).toBe('2')

  expect((await ui.find({ key: 'local_a' }))?.text).toBe('Logging')
  expect((await ui.find({ key: 'local_s' }))?.text).toBe('Board work')
  expect(await ui.find({ type: 'Text', text: /this session/ })).toBeUndefined()
  expect(await ui.find({ type: 'Text', text: '5m ago · claude/board' })).toBeDefined()
  // The board's own session takes its column's hue; the others keep the plain card fill.
  expect((await ui.find({ key: 'card-local_s' }))?.props.backgroundColor).toBe('#3b82f640')
  expect((await ui.find({ key: 'card-local_a' }))?.props.backgroundColor).toBe('#ffffff0f')
  expect((await ui.find({ type: 'Text', text: /20m ago/ }))?.text).toBe('20m ago · claude/logging-a1b2c3')
  expect(await ui.find({ key: 'pin-local_a' })).toBeDefined()
  expect(await ui.find({ key: 'archive-local_a' })).toBeDefined()
  expect((await ui.find({ key: 'pin-local_b' }))?.text).toBe('Unpin')
  expect(await ui.find({ type: 'Svg' })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: 'Local tools' })).toBeDefined()
  // The archived sub-session is counted in its parent but listed only on its card's "Show archived".
  expect(await ui.find({ key: 'local_e' })).toBeUndefined()
  expect(await ui.find({ key: 'card-local_e' })).toBeUndefined()
  expect(await ui.find({ type: 'Text', text: 'Sub-sessions: 1 (1 archived)' })).toBeDefined()

  // The routine run is hidden until asked for, then tagged with its run date.
  expect(await ui.find({ key: 'local_r' })).toBeUndefined()
  await ui.press({ key: 'routines' })
  expect(await ui.find({ key: 'local_r' })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: '03.11.26' })).toBeDefined()

  // Opening the Archived column leaves a card's archived sub-sessions as they were.
  await ui.press({ key: 'expand-archived' })
  expect(await ui.find({ key: 'local_e' })).toBeUndefined()
  expect((await ui.find({ key: 'archived-local_a' }))?.text).toBe('Show 1 archived')
  await ui.press({ key: 'archived-local_a' })
  expect(await ui.find({ key: 'local_e' })).toBeDefined()
  expect((await ui.find({ key: 'archived-local_a' }))?.text).toBe('Hide archived')
  await ui.press({ key: 'archived-local_a' })
  expect(await ui.find({ key: 'local_e' })).toBeUndefined()
  expect(await ui.find({ key: 'local_d' })).toBeDefined()
  expect(await ui.find({ key: 'unarchive-local_d' })).toBeDefined()
  await ui.press({ key: 'delete-local_d' })
  // The delete runs from a timer, outside the press's budget.
  await clock.advance(1)
  expect(calls).toContain('delete_session')
  await ui.press({ key: 'collapse-archived' })
  expect(await ui.find({ key: 'local_d' })).toBeUndefined()

  await pick($, 'title-mode', 'multiline')
  expect(await ui.find({ key: 'open-local_a' })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: 'Logging' })).toBeDefined()
  await pick($, 'title-mode', 'ellipsis')
  await pick($, 'corners', 'rounded')
  expect(await ui.find({ key: 'local_a' })).toBeDefined()

  await ui.press({ key: 'expand-progress' })
  expect(await ui.find({ type: 'Text', text: /^In progress/ })).toBeDefined()

  expect(await ui.find({ key: 'local_c' })).toBeDefined()
  await ui.press({ key: 'week' })
  expect(await ui.find({ key: 'local_c' })).toBeUndefined()

  await ui.select({ key: 'filter', value: 'g1' })
  expect(await ui.find({ key: 'local_b' })).toBeUndefined()
  expect(await ui.find({ key: 'local_a' })).toBeDefined()
  await ui.unmount()

  for (const surface of ['terminal', 'vscode', 'mobile'] as const) {
    const other = await $.ui.mount({ ...PANE, surface })
    expect(await other.find({ key: 'local_a' })).toBeDefined()
    await other.unmount()
  }
})

test('a list too large to pass back is asked again at half the limit', async ($, on) => {
  const clock = mock.clock(on, { now: NOW })
  const limits: unknown[] = []
  on('command.register', () => ({ value: { command: 'kanban' } }))
  on('ui.open', () => ({ value: { isPlaced: true } }))
  on('mcp.call', (_, e) => {
    if (e.tool === 'list_sessions') limits.push(e.args.limit)
    const tooBig = e.tool === 'list_sessions' && Number(e.args.limit) > 300
    const active = SESSIONS.filter(one => !one.isArchived)
    const text = tooBig
      ? 'Error: result (110,095 characters) exceeds maximum allowed tokens.'
      : e.tool === 'list_sessions'
        ? JSON.stringify(e.args.include_archived ? SESSIONS : active)
        : '{}'

    return { value: { content: [{ type: 'text', text }], isError: false } }
  })

  await $.command.run(RUN_KANBAN)
  await clock.advance(1)
  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  await ui.select({ key: 'count', value: 'all' })
  await clock.advance(1)

  // 25 by default, then "All": 1000 refused, 500 refused, 250 fits, for each of the two asks.
  expect(limits).toEqual([25, 25, 1000, 500, 250, 1000, 500, 250])
  expect(await ui.find({ key: 'local_a' })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /exceeds/ })).toBeUndefined()
  await ui.unmount()
})

test('a card is in progress while a sub-session beneath it runs', async ($, on) => {
  const family = [
    { sessionId: 'local_p', title: 'Parent', isRunning: false, isArchived: false, lastActivityAt: '2026-11-03T11:59:00Z', group: null, link: 'claude://x/local_p' },
    { sessionId: 'local_k', title: 'Child', startedBy: 'local_p', isRunning: false, isArchived: false, lastActivityAt: '2026-11-03T11:59:00Z', group: null, link: 'claude://x/local_k' },
    { sessionId: 'local_g', title: 'Grandchild', startedBy: 'local_k', isRunning: true, isArchived: false, lastActivityAt: '2026-11-03T11:59:00Z', group: null, link: 'claude://x/local_g' },
  ]
  const { clock } = engine(on, JSON.stringify(family))
  await $.command.run(RUN_KANBAN)
  await clock.advance(1)

  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  // Only the grandchild runs, yet the whole family's card counts as in progress.
  expect((await ui.find({ type: 'Text', text: /^In progress/ }))?.text).toBe('In progress 1')
  expect(await ui.find({ key: 'local_k' })).toBeDefined()
  // The grandchild is listed too, under the child, and counted in the parent's tasks.
  expect(await ui.find({ key: 'local_g' })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: 'Sub-sessions: 2' })).toBeDefined()
  expect(await ui.find({ key: 'archive-local_p' })).toBeUndefined()
  await ui.unmount()
})

test('sub-sessions of a hidden archived sub-session move up to the card', async ($, on) => {
  const family = [
    { sessionId: 'local_p', title: 'Parent', isRunning: false, isArchived: false, lastActivityAt: '2026-11-03T11:59:00Z', group: null, link: 'claude://x/local_p' },
    { sessionId: 'local_k', title: 'Done child', startedBy: 'local_p', isRunning: false, isArchived: true, lastActivityAt: '2026-11-03T11:58:00Z', group: null, link: 'claude://x/local_k' },
    { sessionId: 'local_g', title: 'Running grandchild', startedBy: 'local_k', isRunning: true, isArchived: false, lastActivityAt: '2026-11-03T11:59:00Z', group: null, link: 'claude://x/local_g' },
  ]
  const { clock } = engine(on, JSON.stringify(family))
  await $.command.run(RUN_KANBAN)
  await clock.advance(1)

  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  // With archived ones hidden the archived child is gone, but its running child still shows.
  expect(await ui.find({ key: 'local_k' })).toBeUndefined()
  expect(await ui.find({ key: 'local_g' })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: 'Sub-sessions: 2 (1 archived)' })).toBeDefined()
  // Shown, the tree is whole again, the grandchild under its own parent.
  await ui.press({ key: 'archived-local_p' })
  expect(await ui.find({ key: 'local_k' })).toBeDefined()
  expect(await ui.find({ key: 'local_g' })).toBeDefined()
  await ui.unmount()
})

test('a session that stops running is announced once', async ($, on) => {
  const running = { sessionId: 'local_w', title: 'Long task', isRunning: true, isArchived: false, lastActivityAt: '2026-11-03T11:59:00Z', group: null, link: 'claude://x/local_w' }
  let reply = [running]
  const toasts: string[] = []
  on('ui.toast', (_, e) => {
    toasts.push(e.text)
    return { value: undefined }
  })
  const { clock } = engine(on, () => JSON.stringify(reply))
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
  await clock.advance(1)
  expect(toasts).toEqual([])

  reply = [{ ...running, isRunning: false }]
  await clock.advance(30_000)
  expect(toasts).toEqual(['Finished: "Long task"'])
  // Still stopped on the next poll: no second toast.
  await clock.advance(30_000)
  expect(toasts).toEqual(['Finished: "Long task"'])
})

test('# copies the session id, through pbcopy where the surface has no clipboard', async ($, on) => {
  const toasts: string[] = []
  const piped: string[] = []
  let canCopy = true
  on('ui.toast', (_, e) => {
    toasts.push(e.text)
    return { value: undefined }
  })
  on('ui.copy', () => ({ value: canCopy ? { isCopied: true } : { isCopied: false, reason: 'no-clipboard' } }))
  on('process.run', (_, e) => {
    if (e.argv[0] === 'pbcopy') piped.push(`${e.argv.join(' ')} < ${e.init?.stdin}`)
    return { value: { exitCode: 0, stdout: '', stderr: '', isStdoutTruncated: false, isStderrTruncated: false } }
  })
  const { clock } = engine(on, JSON.stringify(SESSIONS))
  await $.command.run(RUN_KANBAN)
  await clock.advance(1)

  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  await ui.press({ key: 'copy-local_a' })
  expect(toasts).toEqual(['Copied local_a'])
  expect(piped).toEqual([])
  canCopy = false
  await ui.press({ key: 'copy-local_b' })
  expect(piped).toEqual(['pbcopy < local_b'])
  expect(toasts).toEqual(['Copied local_a', 'Copied local_b'])
  await ui.unmount()
})

test('stacked layout keeps the sections, with collapsed ones as titled bars', async ($, on) => {
  const { clock } = engine(on, JSON.stringify(SESSIONS))
  await $.command.run(RUN_KANBAN)
  await clock.advance(1)

  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  // Stacked is the default layout, so nothing is picked in Settings.
  // A collapsed section is a bar that names itself, unlike a rail.
  expect((await ui.find({ type: 'Text', text: /^In progress/ }))?.text).toBe('In progress 0')
  expect((await ui.find({ type: 'Text', text: /^Archived/ }))?.text).toBe('Archived 1 · 1 sub-session')
  expect(await ui.find({ key: 'local_a' })).toBeDefined()
  await ui.press({ key: 'expand-archived' })
  expect(await ui.find({ key: 'local_d' })).toBeDefined()
  await ui.press({ key: 'collapse-archived' })
  expect(await ui.find({ key: 'local_d' })).toBeUndefined()
  // Today starts open and collapses to a bar with its count like any other section.
  await ui.press({ key: 'collapse-today' })
  expect(await ui.find({ key: 'local_a' })).toBeUndefined()
  expect((await ui.find({ type: 'Text', text: /^Today/ }))?.text).toBe('Today 3')
  await ui.press({ key: 'expand-today' })
  expect(await ui.find({ key: 'local_a' })).toBeDefined()
  await ui.unmount()
})

test('the search box keeps matching cards and a matching sub-session', async ($, on) => {
  const { clock } = engine(on, JSON.stringify(SESSIONS))
  await $.command.run(RUN_KANBAN)
  await clock.advance(1)

  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  await ui.input({ key: 'search', text: 'BACKEND', kind: 'change' })
  // Matched by its section, case aside; the others drop out.
  expect(await ui.find({ key: 'local_b' })).toBeDefined()
  expect(await ui.find({ key: 'local_a' })).toBeUndefined()
  // A branch matches too.
  await ui.input({ key: 'search', text: 'logging-a1', kind: 'change' })
  expect(await ui.find({ key: 'local_a' })).toBeDefined()
  expect(await ui.find({ key: 'local_b' })).toBeUndefined()
  await ui.input({ key: 'search', text: '', kind: 'change' })
  expect(await ui.find({ key: 'local_b' })).toBeDefined()
  await ui.unmount()
})

test('a lost connection keeps the cards, retries soon, and escalates when it lasts', async ($, on) => {
  // What the engine answers while the app's tools reconnect after the Mac wakes.
  const OFFLINE = 'HooksError: session-kanban: $.mcp.call: no connected MCP tool "list_sessions" on a server named "ccd_session_mgmt"'
  let reply = JSON.stringify(SESSIONS)
  const { calls, clock } = engine(on, () => reply)
  await $.command.run(RUN_KANBAN)
  await clock.advance(1)
  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  expect(await ui.find({ key: 'local_a' })).toBeDefined()

  reply = OFFLINE
  await ui.press({ key: 'refresh' })
  await clock.advance(1)
  expect(await ui.find({ key: 'local_a' })).toBeDefined()
  expect((await ui.find({ type: 'Text', text: /Can't reach the app/ }))?.text).toBe(
    "Can't reach the app right now · retrying · showing data from 0m ago",
  )
  expect(await ui.find({ type: 'Text', text: /can't reach the app's session list/ })).toBeUndefined()

  const asked = calls.filter(tool => tool === 'list_sessions').length
  await clock.advance(5_000)
  expect(calls.filter(tool => tool === 'list_sessions').length).toBeGreaterThan(asked)

  await clock.advance(4 * 60_000)
  expect(await ui.find({ type: 'Text', text: /can't reach the app's session list/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: OFFLINE })).toBeDefined()

  reply = JSON.stringify(SESSIONS)
  await clock.advance(30_000)
  expect(await ui.find({ type: 'Text', text: /Can't reach/ })).toBeUndefined()
  expect(await ui.find({ type: 'Text', text: /sessions · updated 0m ago/ })).toBeDefined()
  await ui.unmount()
})

test('any other failure shows the banner at once, with its details', async ($, on) => {
  // The app's tool reports some failures as plain text with isError false.
  const { clock } = engine(on, 'Error: permission denied')
  await $.command.run(RUN_KANBAN)
  await clock.advance(1)

  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  expect(await ui.find({ type: 'Text', text: 'The app could not list your sessions' })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: 'Error: permission denied' })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /Refresh failed · no data yet/ })).toBeDefined()
  await ui.unmount()
})

test('a session with background tasks still running shows as in progress', async ($, on) => {
  let busy = 'local_a 2\n'
  const toasts: string[] = []
  on('ui.toast', (_, e) => {
    toasts.push(e.text)
    return { value: undefined }
  })
  on('process.run', (_, e) => ({
    value: { exitCode: 0, stdout: e.argv[0] === '/bin/sh' ? busy : '', stderr: '', isStdoutTruncated: false, isStderrTruncated: false },
  }))
  const { clock } = engine(on, JSON.stringify(SESSIONS))
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
  await clock.advance(1)

  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  expect((await ui.find({ type: 'Text', text: /^In progress/ }))?.text).toBe('In progress 1')
  expect(await ui.find({ key: 'local_a' })).toBeDefined()
  // When the last task ends the session counts as finished, like any other.
  busy = ''
  await clock.advance(30_000)
  expect((await ui.find({ type: 'Text', text: /^In progress/ }))?.text).toBe('In progress 0')
  expect(toasts).toEqual(['Finished: "Logging"'])
  await ui.unmount()
})

test('/kanban closes a shown board and opens a hidden one', async ($, on) => {
  let shown = true
  const closed: string[] = []
  on('ui.panes', () => ({ value: [{ id: 'session-kanban', title: 'Sessions board', isShown: shown, isFocused: false, isPlaced: true }] }))
  on('ui.close', (_, e) => {
    closed.push(e.id)
    return { value: undefined }
  })
  engine(on, JSON.stringify(SESSIONS))
  expect((await $.command.run(RUN_KANBAN))?.text).toBe('Sessions board closed.')
  expect(closed).toEqual(['session-kanban'])
  // Behind another tab it is brought forward, not closed.
  shown = false
  expect((await $.command.run(RUN_KANBAN))?.text).toBe('Sessions board opened.')
  expect(closed).toEqual(['session-kanban'])
})

test('/kanban closes the board settings with the board, even when they are the tab shown', async ($, on) => {
  const closed: string[] = []
  on('ui.panes', () => ({
    value: [
      { id: 'session-kanban', title: 'Sessions board', isShown: false, isFocused: false, isPlaced: true },
      { id: 'session-kanban-settings', title: 'Board settings', isShown: true, isFocused: true, isPlaced: true },
    ],
  }))
  on('ui.close', (_, e) => {
    closed.push(e.id)
    return { value: undefined }
  })
  engine(on, JSON.stringify(SESSIONS))
  expect((await $.command.run(RUN_KANBAN))?.text).toBe('Sessions board closed.')
  expect(closed).toEqual(['session-kanban', 'session-kanban-settings'])
})

test('archived sessions behind many archived sub-sessions still reach the Archived column', async ($, on) => {
  const parent = { sessionId: 'local_p', title: 'Busy parent', isRunning: false, isArchived: false, lastActivityAt: '2026-11-03T11:59:00Z', group: null, link: 'claude://x/local_p' }
  const subs = Array.from({ length: 30 }, (_, i) => ({
    sessionId: `local_sub${i}`, title: `Sub ${i}`, startedBy: 'local_p', isRunning: false, isArchived: true,
    lastActivityAt: new Date(Date.parse('2026-11-03T11:00:00Z') - i * 60_000).toISOString(), group: null, link: `claude://x/local_sub${i}`,
  }))
  const old = { sessionId: 'local_old', title: 'Old archived', isRunning: false, isArchived: true, lastActivityAt: '2026-11-02T07:00:00Z', group: null, link: 'claude://x/local_old' }
  const asked: number[] = []
  const { clock } = engine(on, args => {
    if (args.include_archived !== true) return JSON.stringify([parent])
    asked.push(Number(args.limit))
    return JSON.stringify([parent, ...subs, old].slice(0, Number(args.limit)))
  })
  await $.command.run(RUN_KANBAN)
  await clock.advance(1)

  // 25 rows hold only the parent and its sub-sessions, so the list is asked again wider.
  expect(asked).toEqual([25, 50])
  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  expect((await ui.find({ type: 'Text', text: /^Archived/ }))?.text).toBe('Archived 1 · 30 sub-sessions')
  await ui.press({ key: 'expand-archived' })
  expect(await ui.find({ key: 'local_old' })).toBeDefined()
  await ui.unmount()
})

test('the board opens by itself in a root session only', async ($, on) => {
  const { clock, opens } = engine(on, JSON.stringify(SESSIONS))
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
  await clock.advance(1)
  expect(opens).toEqual(['session-kanban'])
})

test('with no surface attached the board waits for one instead of opening', async ($, on) => {
  const { clock, opens, surfaces } = engine(on, JSON.stringify(SESSIONS))
  surfaces.length = 0
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
  await clock.advance(1)
  expect(opens).toEqual([])
  surfaces.push('desktop')
  await $.session.attach({ surface: 'desktop', clientId: 'desktop:default' })
  expect(opens).toEqual(['session-kanban'])
  // Only the attach that follows a skipped open opens it.
  await $.session.attach({ surface: 'desktop', clientId: 'desktop:second' })
  expect(opens).toEqual(['session-kanban'])
})

test('a sub-session neither opens the board nor polls until /kanban', async ($, on) => {
  const sub = { ...CURRENT, startedBy: 'local_a' }
  const { calls, clock, opens } = engine(on, JSON.stringify(SESSIONS), sub)
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
  await clock.advance(1)
  expect(opens).toEqual([])
  const listed = calls.filter(tool => tool === 'list_sessions').length
  await clock.advance(60_000)
  expect(calls.filter(tool => tool === 'list_sessions').length).toBe(listed)
  // Asked for, it opens and keeps itself current like anywhere else.
  await $.command.run(RUN_KANBAN)
  expect(opens).toEqual(['session-kanban'])
  await clock.advance(30_000)
  expect(calls.filter(tool => tool === 'list_sessions').length).toBeGreaterThan(listed)
})

// The plugin's store, which outlives a session, as a map a test can preload and read.
function store(on: On, saved: Record<string, unknown> = {}) {
  const stored = new Map<string, unknown>(Object.entries(saved))
  on('store.get', (_, e) => ({ value: stored.get(e.key) }))
  on('store.set', (_, e) => {
    stored.set(e.key, e.value)
    return { value: undefined }
  })

  return stored
}

test('with "In sub-sessions: Open" a sub-session opens the board too', async ($, on) => {
  const sub = { ...CURRENT, startedBy: 'local_a' }
  const stored = store(on)
  const { clock, opens } = engine(on, JSON.stringify(SESSIONS), sub)
  expect(await shownSettings($, ['open-in-subs'])).toEqual(['closed'])
  await pick($, 'open-in-subs', 'open')
  // Kept in the store, so it reaches sessions started later.
  expect(stored.get('isOpenInSubs')).toBe(true)
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
  await clock.advance(1)
  expect(opens).toEqual(['session-kanban'])
})

test('settings chosen in one session are where the next session starts', async ($, on) => {
  // Saved by an earlier session; a value of the wrong type is passed over.
  const stored = store(on, { layoutMode: 'columns', titleMode: 'multiline', cornerStyle: 'rounded', loadCount: 50, openSections: { today: false } })
  const { clock } = engine(on, JSON.stringify(SESSIONS))
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
  await clock.advance(1)

  expect(await shownSettings($, ['layout', 'title-mode', 'corners'])).toEqual(['columns', 'multiline', 'rounded'])
  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  expect((await ui.find({ key: 'count' }))?.props.value).toBe('25')
  expect(await ui.find({ key: 'local_a' })).toBeUndefined()
  // What changes now is saved for the session after.
  await ui.press({ key: 'expand-today' })
  await ui.select({ key: 'filter', value: 'g1' })
  expect(stored.get('openSections')).toEqual({ today: true })
  expect(stored.get('filter')).toBe('g1')
  await ui.unmount()
})

// Answers the activity script with `stdout` and notes "<mode> <since> <ids>" per call.
function activityScript(on: On, stdout: () => string) {
  const asked: string[] = []
  on('process.run', (_, e) => {
    const isActivity = String(e.argv[1]).endsWith('/hooks/activity.sh')
    if (isActivity) asked.push(`${e.argv[3]} ${e.argv[2]} ${String(e.init?.stdin).trim().split('\n').join(',')}`)
    return { value: { exitCode: 0, stdout: isActivity ? stdout() : '', stderr: '', isStdoutTruncated: false, isStderrTruncated: false } }
  })

  return asked
}

test('each card with recent transcript entries shows a week of activity, or of tokens', async ($, on) => {
  const asked = activityScript(
    on,
    () =>
      'hours local_a 2026-11-03T10=5,1000,100 2026-11-03T04=2,9000,900 2026-10-20T10=9,1,1\nhours local_c 2026-10-20T10=9,1,1\n' +
      // Last Wednesday counts on the heatmap; the Tuesday a week ago is past its 7 days.
      'hours local_d 2026-10-28T10=3,10,1 2026-10-27T13=50,1,1\nhours not-a-session 1=1\n',
  )
  const { clock } = engine(on, JSON.stringify(SESSIONS))
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
  await clock.advance(1)

  // Only unarchived sessions active in the window are asked about, from its first hour on.
  expect(asked[0]).toBe('all 2026-10-27T12 local_a,local_b,local_r,local_s')
  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  const timelines = async () => (await ui.findAll({ type: 'Svg' })).filter(found => /^(Activity|Tokens) over/.test(String(found.props.alt)))
  let drawn = await timelines()
  expect(drawn).toHaveLength(1)
  expect(await ui.find({ key: 'activity-local_a' })).toBeDefined()
  expect(drawn[0]?.props.alt).toBe('Activity over the last 7 days: busy in 2 of 56 three-hour spans')
  // The busier span is full height; the hour outside the week is not drawn.
  let source = String(drawn[0]?.props.source)
  expect(source).toContain('<rect x="330" y="2" width="5" height="14"/>')
  // A picture, stretched to the card's width, with no tooltips.
  expect(drawn[0]?.props.isInteractive).toBeUndefined()
  expect(source).toContain('width="4000"')
  expect(source).not.toContain('<title>')
  // The whole board's week, by day and hour, above the sections.
  expect(await ui.find({ key: 'heatmap' })).toBeDefined()

  await pick($, 'activity', 'tokens')
  drawn = await timelines()
  source = String(drawn[0]?.props.source)
  expect(drawn[0]?.props.alt).toBe('Tokens over the last 7 days: busy in 2 of 56 three-hour spans')
  expect(source).toContain('<rect x="318" y="2" width="5" height="14"/>')
  const heat = (await ui.findAll({ type: 'Svg' })).find(found => String(found.props.alt).startsWith('Tokens of the sessions shown'))
  // The grid is wider than any pane, so it fills the board's width; its text sits outside it.
  expect(String(heat?.props.source)).toContain('width="4000"')
  expect(String(heat?.props.source)).not.toContain('<text')
  expect(await ui.find({ key: 'hour-18' })).toBeDefined()
  expect(await ui.find({ key: 'hour-24' })).toBeDefined()
  expect(heat?.props.alt).toBe('Tokens of the sessions shown, by day and hour: busy in 3 of 168 hours in the last 7 days')
  // The last 7 days in the week's order, Monday first; 2026-11-03 is a Tuesday, so it is the brighter day.
  const dayNames = async () => {
    const days = (await ui.findAll({ type: 'Svg' })).find(found => found.props.alt === 'Days of the week')
    return String(days?.props.source)
  }
  expect((await dayNames()).match(/>\w{3}</g)?.join('')).toBe('>Mon<>Tue<>Wed<>Thu<>Fri<>Sat<>Sun<')
  expect(await dayNames()).toContain('fill="#d4d4d4">Tue<')
  // Another first day of the week reorders the rows, and is kept for new sessions.
  expect(await shownSettings($, ['week-start'])).toEqual(['1'])
  await pick($, 'week-start', '0')
  expect((await dayNames()).match(/>\w{3}</g)?.join('')).toBe('>Sun<>Mon<>Tue<>Wed<>Thu<>Fri<>Sat<')

  await pick($, 'activity', 'hidden')
  expect(await timelines()).toHaveLength(0)
  expect(await ui.find({ key: 'heatmap' })).toBeUndefined()
  // Hidden, the script still reads what sessions wait for, but no transcripts.
  await clock.advance(30_000)
  expect(asked.at(-1)?.startsWith('status ')).toBe(true)
  await ui.unmount()

  const terminal = await $.ui.mount({ ...PANE, surface: 'terminal' })
  expect(await terminal.find({ type: 'Svg' })).toBeUndefined()
  await terminal.unmount()
})

test('a session waiting on you has a dot by its title, and the toolbar counts them', async ($, on) => {
  activityScript(on, () => 'status local_b blocked pick one of \\"A\\" or B\nstatus local_c review_ready \nstatus local_a completed nothing\n')
  const { clock } = engine(on, JSON.stringify(SESSIONS))
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
  await clock.advance(1)

  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  expect(await ui.find({ key: 'needs-local_b' })).toBeDefined()
  expect(await ui.find({ key: 'needs-local_c' })).toBeDefined()
  // Just the dot: neither words nor what the session waits for.
  expect(await ui.find({ type: 'Text', text: /pick one of|Needs you|Ready for review/ })).toBeUndefined()
  // A completed turn waits for nothing.
  expect(await ui.find({ key: 'needs-local_a' })).toBeUndefined()
  expect(await ui.find({ type: 'Text', text: /· 1 needs you ·/ })).toBeDefined()
  await ui.unmount()
})

test("a parent card's timeline shows its own activity only, its sub-sessions listed below it", async ($, on) => {
  const withSub = [
    ...SESSIONS,
    { sessionId: 'local_f', title: 'Logging <docs>', startedBy: 'local_a', isRunning: false, isArchived: false, lastActivityAt: '2026-11-03T11:30:00Z', group: { id: 'g1', name: 'Local tools' }, link: 'claude://x/local_f' },
  ]
  activityScript(on, () => 'hours local_a 2026-11-03T10=5,1000,100\nstatus local_f blocked answer me\n')
  const { clock } = engine(on, JSON.stringify(withSub))
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
  await clock.advance(1)

  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  const chart = (await ui.findAll({ type: 'Svg' })).find(found => String(found.props.alt).startsWith('Activity over'))
  expect(chart?.props.alt).toBe('Activity over the last 7 days: busy in 1 of 56 three-hour spans')
  expect(chart?.props.height).toBe(16)
  expect(await ui.find({ key: 'local_f' })).toBeDefined()
  // A sub-session line says when it is the one waiting.
  expect(await ui.find({ key: 'needs-local_f' })).toBeDefined()
  await ui.unmount()
})

test('Settings opens a pane of its own, and can go back to the board row', async ($, on) => {
  const stored = store(on)
  const closed: string[] = []
  on('ui.close', (_, e) => {
    closed.push(e.id)
    return { value: undefined }
  })
  const { clock, opens: opened } = engine(on, JSON.stringify(SESSIONS))
  await $.command.run(RUN_KANBAN)
  await clock.advance(1)

  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  // Settings shares the top row with the search box.
  expect((await ui.find({ key: 'search-row' }))?.text).toBe('Settings')
  await ui.press({ key: 'settings' })
  expect(opened.at(-1)).toBe('session-kanban-settings')
  // The board keeps no settings row while they have a pane.
  expect(await ui.find({ key: 'layout' })).toBeUndefined()
  const pane = await $.ui.mount({ ...SETTINGS, surface: 'desktop' })
  expect((await pane.find({ key: 'settings-place' }))?.props.value).toBe('pane')
  await pane.select({ key: 'settings-place', value: 'row' })
  await pane.unmount()
  expect(closed).toContain('session-kanban-settings')
  expect(stored.get('settingsPlace')).toBe('row')
  // Back in the row, which the Settings button folds away and open again.
  expect(await ui.find({ key: 'layout' })).toBeDefined()
  await ui.press({ key: 'settings' })
  expect(await ui.find({ key: 'layout' })).toBeUndefined()
  await ui.press({ key: 'settings' })
  await ui.select({ key: 'settings-place', value: 'pane' })
  expect(opened.at(-1)).toBe('session-kanban-settings')
  expect(await ui.find({ key: 'layout' })).toBeUndefined()
  await ui.unmount()
})

test('a command with a placeholder goes in the box to complete, and saved commands lose stray spaces', async ($, on) => {
  const stored = store(on, {
    isCommandBarShown: true,
    commandKeys: ['/session:ui-fixes <scope>', '/kit:docs-review ', '/kit:audit < >', '/kit:sweep <>', '/kit:note <...>'],
  })
  const ran: string[] = []
  const filled: string[] = []
  let draft = ''
  on('command.run', (_, e) => {
    ran.push(`${e.command}|${e.args}`)
    return {}
  })
  on('prompt.read', () => ({ value: { text: draft, cursor: draft.length } }))
  on('prompt.fill', (_, e) => {
    filled.push(e.text)
    draft = e.text
    return { isFilled: true }
  })
  const { clock } = engine(on, JSON.stringify(SESSIONS))
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
  const band = await $.ui.mount({ ...BAND, surface: 'desktop' })

  // Every placeholder form gets the violet frame; a plain command keeps its blue one.
  for (const key of [1, 3, 4, 5]) expect((await band.find({ key: `command-frame-${key}` }))?.props.borderColor).toBe('#a78bfa')
  expect((await band.find({ key: 'command-frame-2' }))?.props.borderColor).toBe('suggestion')
  expect((await band.find({ key: 'command-key-1' }))?.text).toBe('ui-fixes')

  await band.press({ key: 'command-key-1' })
  await clock.advance(1)
  expect(ran).toEqual([])
  expect(filled).toEqual(['/session:ui-fixes '])
  // Pressed again with the command already in the box, nothing changes.
  draft = '/session:ui-fixes main'
  await band.press({ key: 'command-key-1' })
  await clock.advance(1)
  expect(filled).toHaveLength(1)
  // A draft of the person's own becomes the value, after the command.
  draft = 'main'
  await band.press({ key: 'command-key-1' })
  await clock.advance(1)
  expect(filled.at(-1)).toBe('/session:ui-fixes main')

  // The trailing space saved before is gone, in the run and in Settings.
  await band.press({ key: 'command-key-2' })
  await clock.advance(1)
  expect(ran).toEqual(['kit:docs-review|'])
  expect((await shownSettings($, ['command-key-2']))[0]).toBe('/kit:docs-review')
  const pane = await $.ui.mount({ ...SETTINGS, surface: 'desktop' })
  await pane.input({ key: 'command-key-2', text: '  /kit:docs-review  ', kind: 'change' })
  await pane.press({ key: 'settings-apply' })
  await pane.unmount()
  expect((stored.get('commandKeys') as string[])[1]).toBe('/kit:docs-review')
  await band.unmount()
})

test('a started command shows on its button until it settles, and a second press is ignored', async ($, on) => {
  store(on, { isCommandBarShown: true, commandKeys: ['/session:close-out'] })
  const ran: string[] = []
  let settle = () => {}
  on('command.run', async (_, e) => {
    ran.push(e.command)
    await new Promise<void>(resolve => (settle = resolve))
    return {}
  })
  const { clock } = engine(on, JSON.stringify(SESSIONS))
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
  const band = await $.ui.mount({ ...BAND, surface: 'desktop' })

  await band.press({ key: 'command-key-1' })
  await clock.advance(1)
  expect((await band.find({ key: 'command-key-1' }))?.text).toBe('close-out …')
  expect((await band.find({ key: 'command-frame-1' }))?.props.borderColor).toBe('#eab308')
  await band.press({ key: 'command-key-1' })
  await clock.advance(1)
  expect(ran).toEqual(['session:close-out'])

  settle()
  await clock.advance(1)
  expect((await band.find({ key: 'command-key-1' }))?.text).toBe('close-out')
  expect((await band.find({ key: 'command-frame-1' }))?.props.borderColor).toBe('suggestion')
  await band.unmount()
})

test('a ! command opens in a terminal tab, orange, and any button can carry a title', async ($, on) => {
  const stored = store(on, {
    isCommandBarShown: true,
    commandKeys: ['!cd ~/DEV/app && pnpm run storybook', '/session:close-out', 'Summarize the diff'],
    commandTitles: ['', 'Close', ''],
  })
  const typed: Record<string, unknown>[] = []
  const toasts: string[] = []
  on('ui.toast', (_, e) => {
    toasts.push(String(e.text ?? e))
    return { value: undefined }
  })
  on('session.cwd', () => ({ value: '/work' }))
  let settle = () => {}
  on('tool.call', { tool: 'mcp__terminal__run_in_terminal' }, async (_, e) => {
    typed.push({ command: e.command, cwd: e.cwd, title: e.title })
    await new Promise<void>(resolve => (settle = resolve))
    return { result: {}, text: '{"tab_id":"c7","cwd":"/work"}\nStarted in new terminal tab "c7".' }
  })
  const shown: Record<string, unknown>[] = []
  on('tool.call', { tool: 'mcp__ccd_view__show_pane' }, (_, e) => {
    shown.push({ pane: e.pane, tab_id: e.tab_id })
    return { result: {}, text: 'shown' }
  })
  const { clock } = engine(on, JSON.stringify(SESSIONS))
  await $.session.start({ cwd: '/work', surface: 'desktop', isInteractive: true })
  const band = await $.ui.mount({ ...BAND, surface: 'desktop' })

  // A shell line runs, so it sits with the commands, orange, named by its last step.
  expect((await band.find({ key: 'command-frame-1' }))?.props.borderColor).toBe('#f97316')
  expect((await band.find({ key: 'command-key-1' }))?.text).toBe('pnpm run storybook')
  expect((await band.find({ key: 'band-commands' }))?.text).toContain('pnpm run storybook')
  // A title replaces the command's name on its button.
  expect((await band.find({ key: 'command-key-2' }))?.text).toBe('Close')

  // The press waits for the line to be typed, so the call is made inside it.
  const pressed = band.press({ key: 'command-key-1' })
  await clock.advance(1)
  expect(toasts).toEqual([])
  expect(typed).toEqual([{ command: 'cd ~/DEV/app && pnpm run storybook', cwd: '/work', title: 'pnpm run storybook' }])
  // Until the line is typed the button reads as started, and a second press opens no second tab.
  expect((await band.find({ key: 'command-key-1' }))?.text).toBe('pnpm run storybook …')
  await band.press({ key: 'command-key-1' })
  await clock.advance(1)
  expect(typed).toHaveLength(1)
  expect(shown).toEqual([])
  settle()
  await pressed
  await clock.advance(1)
  expect((await band.find({ key: 'command-frame-1' }))?.props.borderColor).toBe('#f97316')
  // The tool adds its tab behind the scenes, so the board brings it forward.
  expect(shown).toEqual([{ pane: 'terminal', tab_id: 'c7' }])

  // A title typed in Settings is saved with Apply, trimmed, beside its command.
  const pane = await $.ui.mount({ ...SETTINGS, surface: 'desktop' })
  expect(await pane.find({ key: 'command-title-1' })).toBeDefined()
  await pane.input({ key: 'command-title-1', text: ' Storybook ', kind: 'change' })
  await pane.input({ key: 'command-title-3', text: 'Diff', kind: 'change' })
  await pane.press({ key: 'settings-apply' })
  await pane.unmount()
  expect((stored.get('commandTitles') as string[]).slice(0, 3)).toEqual(['Storybook', 'Close', 'Diff'])
  expect((await band.find({ key: 'command-key-1' }))?.text).toBe('Storybook')
  expect((await band.find({ key: 'command-key-3' }))?.text).toBe('Diff')

  const again = band.press({ key: 'command-key-1' })
  await clock.advance(1)
  expect(typed.at(-1)?.title).toBe('Storybook')
  settle()
  await again
  await band.unmount()
})

test('the slash menu tints the band\'s commands in their button colour', async ($, on) => {
  store(on, { isCommandBarShown: true, commandKeys: ['/session:close-out', '/session:ui-fixes <scope>', 'Summarize the diff'] })
  engine(on, JSON.stringify(SESSIONS))
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
  const row = async (name: string) => {
    const mounted = await $.ui.mount({
      plugin: 'session-kanban',
      component: 'CommandRow',
      props: { name, description: '', source: 'plugin' },
      surface: 'desktop',
    })
    // The engine wraps the row's label in a Text of its own; the mod's tint is inside it.
    const texts = await mounted.findAll({ type: 'Text' })
    await mounted.unmount()
    const tinted = texts.find(found => found.props.color !== undefined)

    return { text: texts[0]?.text, color: tinted?.props.color }
  }

  expect(await row('session:close-out')).toEqual({ text: '/session:close-out', color: 'suggestion' })
  expect(await row('session:ui-fixes')).toEqual({ text: '/session:ui-fixes', color: '#a78bfa' })
  expect(await row('kanban')).toEqual({ text: '/kanban', color: 'success' })
  // A command the band lacks keeps the engine's own row: the mod draws nothing for it.
  await expect(row('session:cleanup')).rejects.toThrow('drew nothing')
})

test('a triage table in a reply gets its outcome cells coloured, the text around it kept', async ($, on) => {
  const stored = store(on)
  engine(on, JSON.stringify(SESSIONS))
  const beneath: string[] = []
  on('ui.render', { component: 'AssistantMessage' }, ($, e) => {
    beneath.push(e.props.text)
    const { Text } = $.ui.resolve(e)
    return <Text>{e.props.text}</Text>
  })
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
  const reply = (text: string) =>
    $.ui.mount({
      plugin: 'session-kanban',
      component: 'AssistantMessage',
      props: { text, isFirstOfReply: true },
      surface: 'desktop',
    })
  const table = [
    '| # | What | Next |',
    '|---|---|---|',
    '| 1 | Fix the `a \\| b` parser | ☑︎ Right now |',
    '| 2 | Pick a name | **□ Decision?** |',
    '| 3 | Add an icon | ↓ To backlog |',
    '| 4 | Rewrite it | ☒︎ Drop |',
  ].join('\n')

  const shown = await reply(`Before\n\n${table}\n\nAfter`)
  const texts = await shown.findAll({ type: 'Text' })
  const colorOf = (label: string) => texts.find(found => found.text === label)?.props.color
  expect(colorOf('☑︎')).toBe('#22c55e')
  expect(colorOf('□')).toBe('#f97316')
  expect(colorOf('↓')).toBe('#3b82f6')
  expect(colorOf('☒︎')).toBe('#9ca3af')
  // Only Markdown can be quoted from the transcript, so every word has to be in one.
  const quotable = (await shown.findAll({ type: 'Markdown' })).map(found => found.props.text)
  for (const words of ['**Next**', 'Fix the `a | b` parser', 'Right now', '**Decision?**', 'To backlog', 'Drop']) {
    expect(quotable).toContain(words)
  }
  expect(beneath.map(text => text.trim())).toEqual(['Before', 'After'])
  await shown.unmount()

  // A fenced table, and one with no outcome column, reach the engine untouched.
  for (const untouched of [`\`\`\`\n${table}\n\`\`\``, '| # | State |\n|---|---|\n| 1 | ☑︎ Done |']) {
    beneath.length = 0
    const plain = await reply(untouched)
    expect(beneath).toEqual([untouched])
    await plain.unmount()
  }

  // On by default; set to Plain in Settings, a triage table stays the engine's too.
  expect(await shownSettings($, ['triage-colors'])).toEqual(['colored'])
  await pick($, 'triage-colors', 'plain')
  expect(stored.get('isTriageColored')).toBe(false)
  beneath.length = 0
  const plain = await reply(table)
  expect(beneath).toEqual([table])
  await plain.unmount()
})

test('short triage columns keep to one line, the long ones share the rest', async () => {
  const sizes = columnSizes({
    header: ['ID', 'What', 'Source', 'Next'],
    rows: [['F18', 'Compare the two sets of rules before each release', '[D4](notes.md)', '↓ To backlog']],
    outcome: 3,
  })
  // The text, a little spare, and its padding: two cells, two more in the coloured block.
  expect(sizes[0]).toEqual({ width: 7, flexShrink: 0 })
  expect(sizes[2]).toEqual({ width: 10, flexShrink: 0 })
  expect(sizes[3]).toEqual({ width: 19, flexShrink: 0 })
  expect(sizes[1]).toEqual({ width: 0, minWidth: 12, flexGrow: 40, flexShrink: 1 })

  // An outcome that carries a reason is long, so it wraps like any long column.
  const [reasoned] = columnSizes({ header: ['Next'], rows: [['↓ To backlog, not before the next release']], outcome: 0 })
  expect(reasoned?.flexGrow).toBe(40)
})

test('a selection gets quick reactions that stack in the draft, by id or as a quote', async ($, on) => {
  store(on)
  let draft = ''
  on('prompt.read', () => ({ value: { text: draft, cursor: draft.length } }))
  on('prompt.fill', (_, e) => {
    draft = e.mode === 'append' ? draft + e.text : e.text
    return { isFilled: true }
  })
  engine(on, JSON.stringify(SESSIONS))
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
  const menu = (text?: string) =>
    $.ui.mount({
      plugin: 'session-kanban',
      component: 'ContextMenu',
      props: text === undefined ? {} : { selection: { text } },
      surface: 'desktop',
    })
  const react = async (text: string, key: string) => {
    const mounted = await menu(text)
    await mounted.press({ key: `reaction-${key}` })
    await mounted.unmount()
  }

  const shown = await menu('C3\tTint the slash menu\tKeep')
  const okRow = await shown.find({ key: 'reaction-ok' })
  expect(okRow?.text).toContain('✓ Ok')
  expect(okRow?.text).toContain('Adds "C3: ok" to your reply')
  expect(await shown.find({ key: 'reaction-not-ok' })).toBeDefined()
  expect(await shown.find({ key: 'reaction-discuss' })).toBeUndefined()
  await shown.unmount()

  await react('C3\tTint the slash menu\tKeep', 'ok')
  await react('P4.1 Split the band', 'not-ok')
  expect(draft).toBe('C3: ok\nP4.1: not ok')
  // A change of mind replaces the earlier verdict; the same pick again adds nothing.
  await react('C3 Tint the slash menu', 'not-ok')
  await react('C3 Tint the slash menu', 'not-ok')
  expect(draft).toBe('C3: not ok\nP4.1: not ok')
  // Text with no id, or a year, is quoted, a blank line apart.
  await react('2026 was the year\nof the band', 'ok')
  expect(draft).toBe('C3: not ok\nP4.1: not ok\n\n> 2026 was the year\n> of the band\n\nok')

  // A menu opened on nothing selected adds no rows.
  const empty = await menu()
  expect(await empty.find({ key: 'reaction-ok' })).toBeUndefined()
  await empty.unmount()
})

test('a selection gets its Markdown back from the message it was drawn from', async () => {
  const source = [
    'An older **Copy** button.',
    '',
    '## What changed',
    '1. **Menu:** pick `Translate`, under [the rows](docs/menu.md).',
    '2. **Card:** shows the text with **Copy** at the top.',
    '',
    '```bash',
    'pnpm test',
    '```',
  ].join('\n')

  // Whole lines come with their heading and list marks; the app leaves the numbers out.
  expect(markdownOf('What changed\nMenu: pick Translate, under the rows.\nCard: shows the text', source)).toBe(
    '## What changed\n1. **Menu:** pick `Translate`, under [the rows](docs/menu.md).\n2. **Card:** shows the text',
  )
  // Part of a line keeps only the marks around it, and a cut one is closed.
  expect(markdownOf('pick Translate', source)).toBe('pick `Translate`')
  // The last words of a line bring what is left of it, here the full stop.
  expect(markdownOf('Copy at the top', source)).toBe('**Copy** at the top.')
  expect(markdownOf('utto', source)).toBe('utto')
  expect(markdownOf('what the older bold said', 'So **what the older bold said was** this')).toBe('**what the older bold said**')
  expect(markdownOf('older bold said', 'So **what the older bold said was** this')).toBe('**older bold said**')
  // Not there in one piece, or no words at all.
  expect(markdownOf('Another text', source)).toBeUndefined()
  expect(markdownOf('…', source)).toBeUndefined()
})

test('a reply in another language than the one asked for is told apart', async () => {
  const passage = '## Next\n2. The kit repo, `tools.json`: move the pin to 1.4.0 and release.'
  // What Haiku once sent back for Ukrainian.
  const polish = '## Next\n2. Repozytorium kit, `tools.json`: przenieść przypięcie na 1.4.0 i wydać wersję.'
  const ukrainian = '## Далі\n2. Репозиторій kit, `tools.json`: перейти на 1.4.0 і випустити версію.'
  const russian = '## Дальше\n2. Репозиторий kit, `tools.json`: перенести закрепление на 1.4.0 и выпустить версию.'
  expect(isInLanguage(ukrainian, passage, 'uk')).toBe(true)
  expect(isInLanguage(russian, passage, 'ru')).toBe(true)
  expect(isInLanguage('## Next\n2. Move the pin.', ukrainian, 'en')).toBe(true)
  for (const [reply, language] of [[polish, 'uk'], [russian, 'uk'], [polish, 'ru'], [ukrainian, 'ru'], [polish, 'en'], [ukrainian, 'en']] as const) {
    expect(isInLanguage(reply, language === 'en' ? 'Щось інше' : passage, language)).toBe(false)
  }
  // Names and code the passage had already say nothing about the language.
  expect(isInLanguage('Claude Code, Vite та Playwright', 'Claude Code, Vite and Playwright', 'uk')).toBe(true)
  expect(isInLanguage('`pnpm test`', '`pnpm test`', 'uk')).toBe(true)
  expect(isInLanguage('Claude Code', 'Claude Code', 'uk')).toBe(true)
  // The passage sent back as it was, unless it was in that language already.
  for (const [text, language] of [[passage, 'uk'], [passage, 'ru'], [russian, 'uk'], [ukrainian, 'ru'], [ukrainian, 'en'], [russian, 'en']] as const) {
    expect(isInLanguage(text, text, language)).toBe(false)
  }
  for (const [text, language] of [[ukrainian, 'uk'], [russian, 'ru'], [passage, 'en']] as const) {
    expect(isInLanguage(text, text, language)).toBe(true)
  }
})

test('a list whose numbers jump keeps them, as a new list from the jump on', async () => {
  expect(keepListNumbers('2. two\n4. four\n5. five\n9. nine')).toBe('2. two\n\n4) four\n5) five\n\n9. nine')
  // Nested lists keep their own count, and the outer one goes on after them.
  expect(keepListNumbers('1. one\n   1. in\n   3. in\n2. two')).toBe('1. one\n   1. in\n\n   3) in\n2. two')
  // Nothing to keep: counted lists, "1." for every item, a new list, code.
  for (const text of ['1. one\n2. two\n\n3. three', '1. one\n1. two\n1. three', '1. one\n2. two\n\nText\n\n1. one', '```\n1. a\n5. b\n```']) {
    expect(keepListNumbers(text)).toBe(text)
  }
})

const TRANSLATION = { ...PANE, requestId: 'session-kanban-translation', props: { ...PANE.props, title: 'Translation' } } as const

test('a selection is translated into the language picked in Settings, on a card above the prompt', async ($, on) => {
  const stored = store(on)
  const asked: { model: string; system: string; prompt: string }[] = []
  let answer: 'ok' | 'fail' = 'ok'
  // Replies in Polish still to come before the asked-for language.
  let polish = 0
  on('model.complete', (_, e) => {
    asked.push({ model: String(e.model), system: String(e.system), prompt: String(e.prompt) })
    const usage = { input_tokens: 1, output_tokens: 1, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 }
    if (answer === 'fail') return { value: { isAnswered: false, reason: 'api-error', status: 529, error: 'overloaded', usage } }
    const word = polish-- > 0 ? 'Tłumaczenie' : String(e.system).includes('into English') ? 'Translation' : 'Переклад'

    return { value: { isAnswered: true, text: `${word} ${asked.length}\r\n`, usage } }
  })
  const copied: string[] = []
  on('ui.copy', (_, e) => {
    copied.push(e.text)
    return { value: { isCopied: true } }
  })
  on('ui.toast', () => ({ value: undefined }))
  on('session.messages', () => ({ value: [{ role: 'assistant', text: '- T2 **Delete** the branch', toolUses: [] }] }))
  const { clock, opens } = engine(on, JSON.stringify(SESSIONS))
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
  const translate = async (text: string) => {
    const menu = await $.ui.mount({ plugin: 'session-kanban', component: 'ContextMenu', props: { selection: { text } }, surface: 'desktop' })
    const label = (await menu.find({ key: 'translate' }))?.text
    await menu.press({ key: 'translate' })
    await menu.unmount()

    return label
  }
  // The card needs no command buttons on; they are off here.
  const card = await $.ui.mount({ ...BAND, surface: 'desktop' })

  // Drawing the menu sends nothing; only the pick does.
  expect(await translate('T2 Delete the branch')).toContain('Translate to Ukrainian')
  expect(asked).toHaveLength(0)
  expect(await card.find({ type: 'Text', text: 'Translating to Ukrainian…' })).toBeDefined()
  await clock.advance(1)
  expect(asked[0]?.model).toBe('haiku')
  expect(asked[0]?.system).toContain('into Ukrainian')
  expect(asked[0]?.prompt).toContain('<text>\n- T2 **Delete** the branch\n</text>')
  expect((await card.find({ type: 'Markdown' }))?.props.text).toBe('Переклад 1')
  await card.press({ key: 'translation-copy' })
  expect(copied).toEqual(['Переклад 1'])

  // A tab of its own takes the text over from the card, and the next pick is a card again.
  await card.press({ key: 'translation-tab' })
  expect(opens).toContain('session-kanban-translation')
  expect(await card.find({ key: 'translation' })).toBeUndefined()
  const tab = await $.ui.mount({ ...TRANSLATION, surface: 'desktop' })
  expect((await tab.find({ type: 'Markdown' }))?.props.text).toBe('Переклад 1')
  expect(await tab.find({ key: 'translation-tab' })).toBeUndefined()
  await tab.unmount()

  // A reply in another language is asked for once more, and a second one is never shown.
  polish = 1
  await translate('T2 Delete the branch')
  await clock.advance(1)
  expect(asked).toHaveLength(3)
  expect((await card.find({ type: 'Markdown' }))?.props.text).toBe('Переклад 3')
  polish = 2
  await translate('T2 Delete the branch')
  await clock.advance(1)
  expect(asked).toHaveLength(5)
  expect(await card.find({ type: 'Markdown' })).toBeUndefined()
  expect((await card.find({ key: 'translation' }))?.text).toContain('did not answer in Ukrainian')

  // Another language, and a selection too long to send whole.
  expect(await shownSettings($, ['translate-language'])).toEqual(['uk'])
  await pick($, 'translate-language', 'en')
  expect(stored.get('translateLanguage')).toBe('en')
  expect(await translate('я'.repeat(7000))).toContain('Translate to English')
  await clock.advance(1)
  expect(asked[5]?.system).toContain('into English')
  expect(asked[5]?.prompt).toContain(`<text>\n${'я'.repeat(6000)}\n</text>`)
  expect(await card.find({ type: 'Text', text: 'Only the first 6000 characters were translated.' })).toBeDefined()

  // A failure says why, with nothing to copy.
  answer = 'fail'
  await translate('Again')
  await clock.advance(1)
  expect(await card.find({ type: 'Text', text: 'Claude did not answer (overloaded, 529).' })).toBeDefined()
  expect(await card.find({ key: 'translation-copy' })).toBeUndefined()

  // With the command buttons on, the card sits under them until it is closed.
  await pick($, 'command-bar', 'shown')
  expect(await card.find({ key: 'board-toggle' })).toBeDefined()
  expect(await card.find({ key: 'translation' })).toBeDefined()
  await card.press({ key: 'translation-close' })
  expect(await card.find({ key: 'translation' })).toBeUndefined()
  expect(await card.find({ key: 'board-toggle' })).toBeDefined()
  await card.unmount()
})

const BAND = {
  plugin: 'session-kanban',
  component: 'AbovePrompt',
  props: { hasSurvey: false, isCollapsed: false, isWorking: false, maxRows: 10, bodyColumns: 140, scroll: { offset: 0, bodyRows: 10 }, view: {} },
} as const

test('command buttons run their slash command, or put their prompt in the box to send', async ($, on) => {
  const stored = store(on)
  const ran: string[] = []
  const filled: string[] = []
  let draft = ''
  on('command.run', (_, e) => {
    ran.push(`${e.command}|${e.args}`)
    return {}
  })
  on('prompt.read', () => ({ value: { text: draft, cursor: draft.length } }))
  on('prompt.fill', (_, e) => {
    filled.push(`${e.mode}:${e.text}`)
    draft = e.mode === 'append' ? draft + e.text : e.text
    return { isFilled: true }
  })
  const { clock, opens } = engine(on, JSON.stringify(SESSIONS))
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })

  const band = await $.ui.mount({ ...BAND, surface: 'desktop' })
  // Off until Settings shows them.
  expect(await band.find({ type: 'Button' })).toBeUndefined()
  await pick($, 'command-bar', 'shown')
  expect(stored.get('isCommandBarShown')).toBe(true)
  expect(await band.find({ type: 'Text', text: 'No commands yet.' })).toBeDefined()
  expect(await band.find({ key: 'command-keys-setup' })).toBeDefined()

  const pane = await $.ui.mount({ ...SETTINGS, surface: 'desktop' })
  // Sections, each titled, with a rule between them.
  expect((await pane.find({ type: 'Text', text: 'Command buttons' }))?.text).toBe('Command buttons')
  // Four between the five sections, one over Apply.
  expect((await pane.findAll({ type: 'Svg' })).map(svg => svg.props.alt)).toEqual(Array(5).fill('Section separator'))
  // Three fields to start with, and one more for each Add command.
  expect(await pane.find({ key: 'command-key-3' })).toBeDefined()
  expect(await pane.find({ key: 'command-key-4' })).toBeUndefined()
  await pane.press({ key: 'command-add' })
  expect(await pane.find({ key: 'command-key-4' })).toBeDefined()
  await pane.input({ key: 'command-key-1', text: '/session:close-out', kind: 'change' })
  await pane.input({ key: 'command-key-4', text: 'Summarize the diff', kind: 'change' })
  // Typing alone puts nothing on the band.
  expect(await band.find({ key: 'command-key-1' })).toBeUndefined()
  expect(stored.get('commandKeys')).toBeUndefined()
  await pane.press({ key: 'settings-apply' })
  // Apply leaves the pane open.
  expect(await pane.find({ key: 'command-key-1' })).toBeDefined()
  await pane.unmount()
  expect(stored.get('commandKeys')).toEqual(['/session:close-out', '', '', 'Summarize the diff', '', '', '', '', '', '', '', ''])

  // Empty slots are left out; a button shows its command's name only.
  expect((await band.find({ key: 'command-key-1' }))?.text).toBe('close-out')
  expect(await band.find({ key: 'command-key-2' })).toBeUndefined()
  expect((await band.find({ key: 'command-key-4' }))?.text).toBe('Summarize the diff')
  // A command's button sits in a blue frame; a prompt's stands plain.
  expect((await band.find({ key: 'command-frame-1' }))?.props.borderColor).toBe('suggestion')
  expect(await band.find({ key: 'command-frame-4' })).toBeUndefined()
  // Commands sit at the leading edge, prompts at the trailing one.
  expect((await band.find({ key: 'band-commands' }))?.text).toBe('close-out')
  expect((await band.find({ key: 'band-prompts' }))?.text).toContain('Summarize the diff')
  // The board's own toggle closes the prompts' side, framed green.
  expect((await band.find({ key: 'board-toggle' }))?.text).toBe('K')
  expect((await band.find({ key: 'board-toggle-frame' }))?.props.borderColor).toBe('success')
  await band.press({ key: 'command-key-1' })
  await band.press({ key: 'command-key-4' })
  await clock.advance(1)
  expect(ran).toContain('session:close-out|')
  // A prompt is left in the box for the person to send as their own.
  expect(filled).toEqual(['replace:Summarize the diff'])
  // Pressed again it is already there, so the draft is left as it is.
  await band.press({ key: 'command-key-4' })
  await clock.advance(1)
  expect(filled).toHaveLength(1)
  // A draft of the person's own keeps its text, the prompt added after it.
  draft = 'Before that,'
  await band.press({ key: 'command-key-4' })
  await clock.advance(1)
  expect(filled.at(-1)).toBe('append: Summarize the diff')
  expect(draft).toBe('Before that, Summarize the diff')

  // A field stays shown while it holds a command, past the three.
  const again = await $.ui.mount({ ...SETTINGS, surface: 'desktop' })
  expect(await again.find({ key: 'command-key-4' })).toBeDefined()
  await again.unmount()

  // K opens the board, which a /kanban run through $.command.run could not:
  // the engine skips the calling plugin's own command hook.
  const opensBefore = opens.length
  await band.press({ key: 'board-toggle' })
  await clock.advance(1)
  expect(opens.slice(opensBefore)).toEqual(['session-kanban'])

  await pick($, 'command-bar', 'hidden')
  expect(await band.find({ type: 'Button' })).toBeUndefined()
  await band.unmount()
})
