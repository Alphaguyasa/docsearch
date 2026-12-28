#!/bin/sh
# Vercel runs this before each build (vercel.json, ignoreCommand).
# Exit 0 skips the deployment, exit 1 builds it.
#
# The corpus bots commit their bookkeeping to main many times during a long ingestion,
# and none of it, nor docs or tests, is part of the site (.vercelignore). The free
# plan allows 100 deployments a day.
#
# Previews are skipped as well: the project's environment variables are set for
# Production only, so a preview build always failed, and CI already builds every branch.
#
# Compared with the last deployment rather than the last commit: a push can carry
# several commits, and a bookkeeping one on top must not hide a real one below it.
# When git cannot tell (the old commit is outside Vercel's shallow clone), it builds.
[ "$VERCEL_ENV" = preview ] && exit 0

git diff --quiet "${VERCEL_GIT_PREVIOUS_SHA:-HEAD^}" HEAD -- . \
  ':(exclude)corpus' ':(exclude)docs' ':(exclude)tests' ':(exclude).github' ':(exclude)*.md' \
  2>/dev/null || exit 1
