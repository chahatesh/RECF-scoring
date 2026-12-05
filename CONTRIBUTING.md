# Contributing to FieldDesk

## Start a change

1. [Fork the repository](https://github.com/chahatesh/RECF-scoring/fork) and clone your fork.
2. Create a branch from `main` for your change. Use the [local setup guide](README.md#run-locally) to start FieldDesk.
3. Reproduce the problem or try the new behavior with a sample competition. For a scoring change, include the relevant game rule and an example scorecard in your pull request.

## Check your work

Run `npm test`. For a visual change, try the affected page on desktop and at a narrow screen width. For changes to phone pairing or participant links, enable `FIELDDESK_DEV=1` and try the link in a separate browser window.

## Open a pull request

Push your branch to your fork and [open a pull request](https://github.com/chahatesh/RECF-scoring/compare) targeting `chahatesh/RECF-scoring:main`. Describe what changed, why it matters, and how you tested it. A screenshot helps reviewers see layout changes. Use sample data in screenshots and examples.

If a reviewer asks for changes, push another commit to the same branch. GitHub adds it to the open pull request.
