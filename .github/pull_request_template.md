## Summary

<!-- What changes and why. The title is a Conventional Commit: fix: …, feat: …, docs: … -->

## User-facing changes

<!-- Tool names, descriptions, input schemas or annotations; environment variables; the audit-line
format; outputs clients parse. Write "None" if there are none. -->

## Checklist

- [ ] `npm run check` passes.
- [ ] The integration suite passes on a throwaway container, if routes, domains, redaction or a
      write path changed.
- [ ] Documents named in the triggers (CONTRIBUTING.md § Documentation) are updated, and every
      touched statement is still true of the code.
- [ ] The diff and the commit messages contain no environment details (hosts, domains, IPs, paths,
      production values).
