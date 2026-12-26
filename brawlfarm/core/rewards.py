"""
Rewards: the session's reward events and the recap printed at the end of a run.

Pure bookkeeping: it never touches ADB or the game. The farm loop adds a skin event when it
handles a skin popup; format_recap turns games, trophies and skins into text.
"""

from __future__ import annotations

from dataclasses import dataclass, field


@dataclass
class SessionRewards:
    """Everything gained during one automation session.

    `events` is the running list of reward dicts; the controller adds the skins.
    """

    events: list[dict] = field(default_factory=list)

    def add_event(self, event: dict) -> None:
        self.events.append(event)

    def skins(self) -> list[dict]:
        """All skin-unlock events recorded this session."""
        return [e for e in self.events if e.get("kind") == "skin"]


def _title(text: str) -> str:
    """Title-case a SCREAMING reward name for display ("NIGHT WITCH MORTIS" ->
    "Night Witch Mortis"). Leaves already-mixed text alone-ish via str.title."""
    return text.title() if text else text


def format_recap(
    session: SessionRewards,
    trophies_gained: int | None = None,
    games_played: int | None = None,
) -> str:
    """Render a clean, human-readable session summary.

    Games played and trophies are always shown when provided. Skins are
    listed by name.
    """
    lines = ["Session recap"]

    if games_played is not None:
        lines.append(f"- Games played: {games_played:,}")
    if trophies_gained is not None:
        lines.append(f"- Trophies: {trophies_gained:+,}")

    skins = session.skins()
    if skins:
        labels = []
        for s in skins:
            name = _title(s.get("name") or "Unknown")
            rarity = s.get("rarity")
            labels.append(f"{name} ({rarity.title()})" if rarity else name)
        lines.append(f"- Skins unlocked: {', '.join(labels)}")

    return "\n".join(lines)
