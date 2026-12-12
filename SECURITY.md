# Security Policy

## Supported versions

The latest version on the default branch is the supported version.

## Reporting a vulnerability

Please do not publish exploit details, credentials, personal data, or an unpatched vulnerability in a public issue.

Use GitHub's private vulnerability reporting or private security advisory feature for this repository when available. Include the affected commit, impact, and safe reproduction steps. Please allow time for investigation and a fix before public disclosure.

## Operational notes

- API keys belong in the hosting provider's secret environment variables, never in source files or browser code.
- Rotate any key that has been committed or exposed.
- The public manifest and stream endpoints are intentionally accessible to Nuvio clients; they are not administrative endpoints.
