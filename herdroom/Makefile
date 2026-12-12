.POSIX:

PREFIX = /usr/local
BINDIR = ${PREFIX}/bin
PYTHON = python3
SWIFT = swift
NAME = herdroom
APP = macos/Herdroom.app

all:

# Build macOS menu bar app bundle with quota.py inside Contents/Resources/.
app:
	${SWIFT} build --package-path macos -c release --product Herdroom
	bin_dir="$$(${SWIFT} build --package-path macos -c release --product Herdroom --show-bin-path)" && \
	rm -rf "${APP}" && \
	mkdir -p "${APP}/Contents/MacOS" "${APP}/Contents/Resources" && \
	cp "$${bin_dir}/Herdroom" "${APP}/Contents/MacOS/Herdroom" && \
	install -m 755 quota.py "${APP}/Contents/Resources/quota.py" && \
	cp macos/AppIcon.icns "${APP}/Contents/Resources/AppIcon.icns" && \
	cp macos/Info.plist "${APP}/Contents/Info.plist" && \
	if command -v codesign >/dev/null 2>&1; then \
		codesign --force --sign - "${APP}"; \
	fi && \
	printf 'built %s\n' "${APP}"

test:
	${PYTHON} -m unittest test_quota.py

install:
	mkdir -p "${DESTDIR}${BINDIR}"
	install -m 755 quota.py "${DESTDIR}${BINDIR}/${NAME}"

uninstall:
	rm -f "${DESTDIR}${BINDIR}/${NAME}"

clean:
	rm -rf "${APP}" macos/.build

.PHONY: all app test install uninstall clean
