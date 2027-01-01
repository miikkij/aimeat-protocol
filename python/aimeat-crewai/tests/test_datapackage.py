"""
What the data package reader says when it refuses, with no node and no live package.

These two sat in test_datapackage_live.py, where the whole module skips without AIMEAT_TEST_PACKAGE,
so they ran for nobody (moved 2027-01-02, with the version check that went to test_imports.py).
"""
from __future__ import annotations

import pytest

from aimeat_crewai.datapackage import AimeatPackageError, QualityGateRefused, _to_package


def test_a_refusal_names_the_row_and_the_field_in_its_message() -> None:
    """What an agent prints is `str(exc)`. The coordinates were on `.issues` from the start and the
    message said only "2 row/column problem(s)", so the one thing a crew could tell its user was a
    count of problems it could not point at."""
    exc = QualityGateRefused(
        "2 row/column problem(s): the data does not validate against its own Table Schema.",
        [{"resource": "rows", "row": 3, "field": "days", "message": 'expected integer, got "seitseman"'},
         {"resource": "rows", "row": 9, "field": "startDate", "message": "expected date"}],
    )
    said = str(exc)
    assert "row 3" in said and "days" in said, said
    assert "seitseman" in said, said
    assert "1 more" in said, said
    assert len(exc.issues) == 2


def test_a_plain_frictionless_descriptor_is_refused_rather_than_half_read() -> None:
    """A package without the AIMEAT block has no provenance, no chain and no producer. Inventing
    values for those fields would be worse than saying so.

    Tested against the mapping rather than over HTTP: the refusal is in the mapping step, and a
    local file server here would only be testing `requests`."""
    with pytest.raises(AimeatPackageError, match="without an `aimeat` block"):
        _to_package({"name": "plain", "resources": []}, "https://example.test/datapackage.json")
