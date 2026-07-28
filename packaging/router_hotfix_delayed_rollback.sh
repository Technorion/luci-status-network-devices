#!/bin/sh

set -eu

if [ "${1:-}" = "start" ]; then
	pidfile="${2:?missing pidfile}"
	shift 2
	start-stop-daemon -S -b -m -p "$pidfile" -x "$0" -- run "$@"
	exit 0
fi

if [ "${1:-}" = "run" ]; then
	shift
fi

delay="${1:-240}"
rollback="${2:-/tmp/network-devices-release-rollback.sh}"
stage="${3:-/tmp/network-devices-release-stage}"
backup="${4:-/tmp/network-devices-release-backup}"

sleep "$delay"
exec "$rollback" "$stage" "$backup"
