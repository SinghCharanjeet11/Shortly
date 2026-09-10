// Enforces Conventional Commits, e.g. `feat(urls): add custom alias support`.
//
// Why bother: a machine-readable history means the changelog can be generated,
// releases can be versioned semantically, and `git log --oneline` is genuinely
// readable months later. It is also the convention nearly every company uses.
export default {
  extends: ['@commitlint/config-conventional'],
  rules: {
    // The scope should name the module the change belongs to. Not enforced as a
    // fixed list yet — modules are still being created during Phases 0–7.
    'type-enum': [
      2,
      'always',
      [
        'feat', // a new user-facing capability
        'fix', // a bug fix
        'refactor', // behaviour-preserving code change
        'perf', // performance improvement
        'test', // adding or fixing tests
        'docs', // documentation only
        'build', // build system, dependencies, Docker
        'ci', // CI pipeline changes
        'chore', // housekeeping with no src impact
        'revert',
      ],
    ],
    'subject-case': [2, 'never', ['upper-case', 'pascal-case', 'start-case']],
    'body-max-line-length': [0], // long explanatory bodies are encouraged
  },
};
