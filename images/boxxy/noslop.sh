#!/bin/sh
# The boxxy image's noslop: its CLI from the agent image's pin, on the image's Bun.
exec bun /opt/noslop/node_modules/@noslop/cli/cli.js "$@"
