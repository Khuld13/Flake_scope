export const demoDashboard = {
  mode: 'demo',
  range: 'Last 7 days',
  metrics: [
    { id: 'flake-rate', label: 'Flake rate', value: '3.8%', change: '-0.6%', direction: 'down', detail: 'vs. previous 7 days' },
    { id: 'flaky-tests', label: 'Flaky tests', value: '24', change: '+3', direction: 'up', detail: 'across 8 test suites' },
    { id: 'reruns-saved', label: 'Reruns avoided', value: '186', change: '+12%', direction: 'up', detail: 'estimated this week' },
    { id: 'mean-time', label: 'Mean time to resolve', value: '2.4h', change: '-18m', direction: 'down', detail: 'vs. previous 7 days' }
  ],
  trend: [
    { day: 'Mon', rate: 3.8 }, { day: 'Tue', rate: 5.1 }, { day: 'Wed', rate: 4.3 },
    { day: 'Thu', rate: 6.2 }, { day: 'Fri', rate: 4.8 }, { day: 'Sat', rate: 2.6 }, { day: 'Sun', rate: 3.8 }
  ],
  recentTests: [
    { id: 't1', name: 'should retry request after timeout', suite: 'src/api/client.test.ts', framework: 'Jest', failures: 8, runs: 42, lastSeen: '12 min ago', status: 'flaky', owner: 'Platform' },
    { id: 't2', name: 'renders results with empty filters', suite: 'src/search/SearchPanel.spec.tsx', framework: 'Vitest', failures: 5, runs: 38, lastSeen: '34 min ago', status: 'flaky', owner: 'Web app' },
    { id: 't3', name: 'creates session with valid token', suite: 'src/auth/session.test.ts', framework: 'Jest', failures: 4, runs: 51, lastSeen: '1 hr ago', status: 'flaky', owner: 'Identity' },
    { id: 't4', name: 'loads dashboard summary', suite: 'src/dashboard/summary.test.ts', framework: 'Playwright', failures: 3, runs: 29, lastSeen: '2 hrs ago', status: 'investigating', owner: 'Web app' }
  ]
};
