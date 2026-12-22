"""Command line of the Lichess bridge: check, upgrade, run, challenge. See docs/lichess.md."""

from __future__ import annotations

import argparse
import logging
import signal
import sys

from chessbot.lichess.bot import DEFAULT_SPEEDS, Bot, Policy
from chessbot.lichess.client import (
    DEFAULT_BASE_URL,
    DEFAULT_TOKEN_FILE,
    Client,
    ConfigError,
    HttpError,
    LichessError,
    StreamDropped,
    load_token,
)
from chessbot.lichess.engine import MAX_THREADS, EngineError, EngineSetup

log = logging.getLogger("chessbot.lichess")
UPGRADE_FLAG = "--upgrade-account-permanently"


class _Redact(logging.Filter):
    """Last line of defence: no log line may carry the token, whatever put it there."""

    def __init__(self, client: Client) -> None:
        super().__init__()
        self._client = client

    def filter(self, record: logging.LogRecord) -> bool:
        record.msg = self._client.redact(record.getMessage())
        record.args = None
        return True


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(description="Play the compiled core on Lichess as a bot account.")
    common = argparse.ArgumentParser(add_help=False)
    common.add_argument("--token-file", default=DEFAULT_TOKEN_FILE,
                        help="file holding the token (used if LICHESS_BOT_TOKEN is not set); the token is never an argument")
    common.add_argument("--base-url", default=DEFAULT_BASE_URL,
                        help="only for tests against a local fake server; plain http is refused unless the host is localhost or 127.0.0.1")
    common.add_argument("--verbose", action="store_true", help="log more (the token is never logged)")
    sub = parser.add_subparsers(dest="command", required=True)
    sub.add_parser("check", parents=[common], help="read the account and say whether it is a bot account (changes nothing)")
    up = sub.add_parser("upgrade", parents=[common], help="turn the account into a bot account (cannot be undone)")
    up.add_argument(UPGRADE_FLAG, dest="confirm_account", metavar="ACCOUNT",
                    help="the account name, typed out, to confirm the irreversible upgrade")
    run = sub.add_parser("run", parents=[common], help="play: accept challenges and play the games")
    run.add_argument("--core", default=None, help="path of the compiled core (default: core/chessbot-core)")
    run.add_argument("--eval-file", default=None, help="network file for the core (default: the shipped network, exported at start-up)")
    run.add_argument("--move-overhead-ms", type=int, default=300, help="milliseconds kept back per move for network delay (default 300)")
    run.add_argument("--max-games", type=int, default=1, help="games at the same time (default 1)")
    run.add_argument("--speeds", default=",".join(DEFAULT_SPEEDS),
                     help="comma list of speeds to accept: bullet,blitz,rapid (default), also classical, ultraBullet. "
                          "Without --clock-search the engine plans a node budget from a speed measurement, which is "
                          "the weaker choice on a bullet clock: use --speeds blitz,rapid to decline bullet")
    run.add_argument("--clock-search", action="store_true",
                     help="Lichess mode: the core searches against the real clock (ClockSearch) instead of a node budget. "
                          "Off by default; never used for any measurement (AGENTS.md)")
    run.add_argument("--threads", type=int, default=1, metavar="N",
                     help="Lichess mode: search threads (the core's Threads option, 1 to 16; default 1). Needs --clock-search")
    run.add_argument("--search-upgrades", action="store_true",
                     help="turn on the core's PartialRoot, Aspiration and Iir options (off by default)")
    run.add_argument("--fast-search", action="store_true",
                     help="use the core's second, much stronger search (FastSearch, with a 256 MB memory kept between "
                          "moves) instead of the first one and its options (off by default)")
    run.add_argument("--no-rated", action="store_true", help="decline rated challenges")
    run.add_argument("--no-casual", action="store_true", help="decline casual challenges")
    run.add_argument("--no-bots", action="store_true", help="decline challenges from bots")
    run.add_argument("--no-humans", action="store_true", help="decline challenges from humans")
    ch = sub.add_parser("challenge", parents=[common], help="send ONE challenge, by hand")
    ch.add_argument("username")
    ch.add_argument("--time", type=int, required=True, metavar="SECONDS", help="initial clock in seconds (for example 180)")
    ch.add_argument("--increment", type=int, required=True, metavar="SECONDS", help="increment in seconds (for example 2)")
    ch.add_argument("--rated", action="store_true", help="make it rated (default: casual)")
    return parser


def _setup_logging(verbose: bool) -> None:
    logging.basicConfig(level=logging.DEBUG if verbose else logging.INFO, format="%(asctime)s %(levelname)s %(message)s",
                        datefmt="%H:%M:%S")


def main(argv: list[str] | None = None, *, sleep=None, clock=None) -> int:
    args = build_parser().parse_args(argv)
    _setup_logging(args.verbose)
    try:
        token = load_token(args.token_file)
        extra = {k: v for k, v in (("sleep", sleep), ("clock", clock)) if v is not None}
        client = Client(token, args.base_url, **extra)
        logging.getLogger().addFilter(_Redact(client))
        for handler in logging.getLogger().handlers:
            handler.addFilter(_Redact(client))
        return {"check": cmd_check, "upgrade": cmd_upgrade, "run": cmd_run, "challenge": cmd_challenge}[args.command](args, client)
    except (LichessError, EngineError) as exc:
        print(f"error: {exc}", file=sys.stderr)
        return 1


def cmd_check(args, client: Client) -> int:
    account = client.account()
    name, title = account.get("username") or account.get("id") or "?", account.get("title")
    print(f"account: {name}")
    if title == "BOT":
        print("This is a bot account. 'run' can play with it.")
        return 0
    print("This is NOT a bot account (a normal account cannot use the Bot API).")
    print(f"If it is the account meant for the bot and it has played no games, see 'upgrade' ({UPGRADE_FLAG}).")
    return 1


def cmd_upgrade(args, client: Client) -> int:
    account = client.account()
    name = str(account.get("username") or "")
    count = account.get("count")
    if not name or not isinstance(count, dict) or not isinstance(count.get("all"), int):
        print("error: the account answer is not what was expected; refusing to upgrade.", file=sys.stderr)
        return 1
    if account.get("title") == "BOT":
        print(f"{name} is already a bot account. Nothing to do.")
        return 0
    print(f"Account: {name}")
    print("The upgrade turns this account into a BOT account. It CANNOT BE UNDONE: the account can then only play as a bot,")
    print("never as a human. Lichess allows it only for an account that has played no games.")
    if count["all"] != 0:
        print(f"error: the account has played {count['all']} game(s); Lichess will not upgrade it. Nothing was changed.", file=sys.stderr)
        return 1
    if args.confirm_account is None:
        print(f"Nothing was changed. To go ahead, run again with: {UPGRADE_FLAG} {name}")
        return 2
    if args.confirm_account != name:
        print("error: the name given does not match this account. Nothing was changed.", file=sys.stderr)
        return 2
    client.upgrade_to_bot()
    print(f"{name} is now a bot account.")
    return 0


def cmd_challenge(args, client: Client) -> int:
    if args.time < 0 or args.increment < 0:
        print("error: the clock cannot be negative", file=sys.stderr)
        return 2
    client.challenge(args.username, rated=args.rated, limit_s=args.time, increment_s=args.increment)
    print(f"challenge sent to {args.username}: {args.time}+{args.increment}, {'rated' if args.rated else 'casual'}")
    return 0


def cmd_run(args, client: Client) -> int:
    if args.max_games < 1 or args.move_overhead_ms < 0:
        print("error: --max-games must be at least 1 and --move-overhead-ms cannot be negative", file=sys.stderr)
        return 2
    speeds = tuple(s.strip() for s in args.speeds.split(",") if s.strip())
    valid = {"ultraBullet", "bullet", "blitz", "rapid", "classical"}
    if not speeds or not set(speeds) <= valid:
        print("error: --speeds takes a comma list of " + ", ".join(sorted(valid)), file=sys.stderr)
        return 2
    if not 1 <= args.threads <= MAX_THREADS or (args.threads > 1 and not args.clock_search):
        print(f"error: --threads takes 1 to {MAX_THREADS}, and above 1 needs --clock-search", file=sys.stderr)
        return 2
    setup = EngineSetup(binary=args.core, eval_file=args.eval_file, move_overhead_ms=args.move_overhead_ms,
                        clock_search=args.clock_search, threads=args.threads,
                        search_upgrades=args.search_upgrades, fast_search=args.fast_search)
    try:
        policy = Policy(speeds=speeds, accept_rated=not args.no_rated, accept_casual=not args.no_casual,
                        accept_bots=not args.no_bots, accept_humans=not args.no_humans, max_games=args.max_games)
        bot = Bot(client, setup.new_engine, policy)
        presses = {"n": 0}

        def on_signal(signum, frame):
            presses["n"] += 1
            (bot.request_stop if presses["n"] == 1 else bot.force_stop)()

        old = {s: signal.signal(s, on_signal) for s in (signal.SIGINT, signal.SIGTERM)}
        try:
            bot.run()
        finally:
            for s, h in old.items():
                signal.signal(s, h)
        return 0
    finally:
        setup.cleanup()
