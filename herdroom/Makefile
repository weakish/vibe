.POSIX:

PREFIX = /usr/local
BINDIR = ${PREFIX}/bin
PYTHON = python3
NAME = herdroom

all:

test:
	${PYTHON} -m unittest test_quota.py

install:
	mkdir -p "${DESTDIR}${BINDIR}"
	install -m 755 quota.py "${DESTDIR}${BINDIR}/${NAME}"

uninstall:
	rm -f "${DESTDIR}${BINDIR}/${NAME}"

.PHONY: all test install uninstall
