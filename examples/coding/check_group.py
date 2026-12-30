"""A handled subcommand error must not invoke the group a second time."""

from contextlib import suppress

import click
from click.testing import CliRunner

events = []


@click.group()
def cli():
    events.append("group")


@cli.command()
@click.pass_context
def update(ctx):
    ctx.with_resource(suppress(RuntimeError))
    events.append("update")
    raise RuntimeError("write failed")


result = CliRunner().invoke(cli, ["update"])
print("Click exit", result.exit_code, "callbacks", events)
assert result.exit_code == 0
assert events == ["group", "update"]
