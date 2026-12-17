"""Run the Atoll server or its terminal client."""

import argparse
from concurrent.futures import ThreadPoolExecutor
from contextlib import ExitStack, contextmanager
import fcntl
from http.server import HTTPServer
from ipaddress import IPv4Address
import os
from pathlib import Path
import signal
import ssl
import sys
from threading import Event, TIMEOUT_MAX


OWNER_HOST = "127.0.0.1"
OWNER_PORT = 8765


def port_number(value: str) -> int:
    try:
        port = int(value)
    except ValueError as exc:
        raise argparse.ArgumentTypeError("expected a port number") from exc
    if not 1 <= port <= 65535:
        raise argparse.ArgumentTypeError("port must be between 1 and 65535")
    return port


def federation_address(value: str) -> tuple[str, int]:
    host, _, port = value.rpartition(":")
    try:
        address = IPv4Address(host)
    except ValueError as exc:
        raise argparse.ArgumentTypeError("expected IPV4:PORT") from exc
    return str(address), port_number(port)


def positive_seconds(value: str) -> float:
    try:
        seconds = float(value)
    except ValueError as exc:
        raise argparse.ArgumentTypeError("expected an interval in seconds") from exc
    if not 0 < seconds <= TIMEOUT_MAX:
        raise argparse.ArgumentTypeError("interval must be positive and within the system's timer range")
    return seconds


def arguments(argv: list[str] | None = None) -> argparse.Namespace:
    parser = argparse.ArgumentParser(description=__doc__)
    commands = parser.add_subparsers(dest="command", required=True)
    serve = commands.add_parser("serve", help="start an instance")
    tui = commands.add_parser("tui", help="open the terminal client")
    for command in (serve, tui):
        command.add_argument("--data", type=Path, required=True,
                             help="instance data directory")
        command.add_argument("--owner-port", type=port_number, default=OWNER_PORT,
                             help="loopback owner API port (default: %(default)s)")

    serve.add_argument("--domain", required=True, help="public identity domain")
    serve.add_argument("--name", help="display name (defaults to the domain)")
    serve.add_argument("--summary", default="", help="public profile description")
    serve.add_argument("--refresh-interval", type=positive_seconds, default=300.0,
                       metavar="SECONDS", help="background refresh interval (default: 300)")
    serve.add_argument("--federation-listen", type=federation_address, metavar="IPV4:PORT",
                       help="enable a separate federation listener")
    serve.add_argument("--tls-cert", type=Path, help="federation certificate chain (PEM)")
    serve.add_argument("--tls-key", type=Path, help="federation private key (PEM)")
    serve.add_argument("--upstream-compatible", action="store_true",
                       help="match upstream media and reaction access behavior")

    args = parser.parse_args(argv)
    if args.command == "serve":
        if bool(args.tls_cert) != bool(args.tls_key):
            serve.error("--tls-cert and --tls-key must be used together")
        if args.tls_cert and not args.federation_listen:
            serve.error("TLS options require --federation-listen")
        if (args.federation_listen and not args.tls_cert
                and not IPv4Address(args.federation_listen[0]).is_loopback):
            serve.error("a federation listener without TLS must use a loopback address")
    args.data = args.data.expanduser()
    return args


@contextmanager
def lock_data_directory(path: Path):
    path.mkdir(mode=0o700, parents=True, exist_ok=True)
    descriptor = os.open(path / "serve.lock", os.O_WRONLY | os.O_CREAT, 0o600)
    try:
        try:
            fcntl.flock(descriptor, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError as exc:
            raise RuntimeError(f"another Atoll server is using {path}") from exc
        yield
    finally:
        os.close(descriptor)


def federation_tls(args: argparse.Namespace) -> ssl.SSLContext | None:
    if args.tls_cert is None:
        return None
    context = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
    context.minimum_version = ssl.TLSVersion.TLSv1_2
    context.load_cert_chain(args.tls_cert.expanduser(), args.tls_key.expanduser())
    return context


def run_listeners(listeners: list[tuple[HTTPServer, str, str]]) -> None:
    listener_exited = Event()
    stopping = False

    def request_shutdown(_signal, _frame):
        nonlocal stopping
        stopping = True

    with ExitStack() as cleanup:
        for signum in (signal.SIGINT, signal.SIGTERM):
            previous = signal.signal(signum, request_shutdown)
            cleanup.callback(signal.signal, signum, previous)
        executor = cleanup.enter_context(ThreadPoolExecutor(max_workers=len(listeners)))
        started = {}
        try:
            for listener, label, scheme in listeners:
                future = executor.submit(listener.serve_forever)
                started[listener] = future
                future.add_done_callback(lambda _future: listener_exited.set())
                host, port = listener.server_address[:2]
                print(f"{label} listening on {scheme}://{host}:{port}", flush=True)
            while not stopping and not listener_exited.wait(timeout=0.25):
                pass
        finally:
            for listener, future in started.items():
                if not future.done():
                    listener.shutdown()
        for future in started.values():
            future.result()


def serve(args: argparse.Namespace) -> None:
    from server import AtollHTTPServer, Instance

    tls = federation_tls(args)
    with lock_data_directory(args.data), ExitStack() as servers:
        instance = Instance(
            args.data, args.domain, args.name or args.domain, args.summary,
            upstream_compatible=args.upstream_compatible,
        )
        owner = servers.enter_context(
            AtollHTTPServer((OWNER_HOST, args.owner_port), instance, owner=True)
        )
        listeners = [(owner, "Owner API", "http")]
        if args.federation_listen:
            federation = servers.enter_context(
                AtollHTTPServer(args.federation_listen, instance, owner=False)
            )
            if tls is not None:
                federation.socket = tls.wrap_socket(
                    federation.socket, server_side=True, do_handshake_on_connect=False
                )
            listeners.append((federation, "Federation", "https" if tls else "http"))
        instance.start_background(args.refresh_interval)
        try:
            run_listeners(listeners)
        finally:
            instance.stop_background()


def tui(args: argparse.Namespace) -> None:
    from tui import run_tui

    token_path = args.data / "owner.token"
    try:
        token = token_path.read_text(encoding="ascii").strip()
    except FileNotFoundError as exc:
        raise RuntimeError(f"start the server for {args.data} before opening the TUI") from exc
    if not token:
        raise ValueError(f"empty owner token in {token_path}")
    run_tui(f"http://{OWNER_HOST}:{args.owner_port}", token)


def main(argv: list[str] | None = None) -> int:
    args = arguments(argv)
    try:
        if args.command == "serve":
            serve(args)
        else:
            tui(args)
    except (OSError, RuntimeError, ValueError) as exc:
        print(f"atoll: {exc}", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
