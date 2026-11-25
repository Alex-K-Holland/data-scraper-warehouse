"""Pydantic models for the source fields we use, plus dataset definitions.

Field names verified against live v2/v3 payloads on 2026-11-25."""
from __future__ import annotations

from dataclasses import dataclass
from datetime import datetime
from decimal import Decimal

from pydantic import BaseModel, ConfigDict, Field


class _Base(BaseModel):
    model_config = ConfigDict(extra="allow")


class Declaration(_Base):
    id: str = Field(min_length=1)
    disasterNumber: int
    state: str = Field(min_length=2, max_length=2)
    declarationType: str = Field(min_length=2, max_length=2)
    declarationDate: datetime
    incidentType: str
    incidentBeginDate: datetime
    incidentEndDate: datetime | None = None
    disasterCloseoutDate: datetime | None = None
    fipsStateCode: str = Field(pattern=r"^\d{2}$")
    fipsCountyCode: str = Field(pattern=r"^\d{3}$")
    placeCode: str | None = None
    designatedArea: str | None = None
    declarationTitle: str | None = None
    femaDeclarationString: str | None = None
    ihProgramDeclared: bool
    iaProgramDeclared: bool
    paProgramDeclared: bool
    hmProgramDeclared: bool
    lastRefresh: datetime


class Claim(_Base):
    id: int
    dateOfLoss: datetime
    asOfDate: datetime | None = None
    state: str | None = None
    countyCode: str | None = None
    ratedFloodZone: str | None = None
    floodZoneCurrent: str | None = None
    occupancyType: int | None = None
    causeOfDamage: str | None = None
    waterDepth: Decimal | None = None
    buildingDamageAmount: Decimal | None = None
    contentsDamageAmount: Decimal | None = None
    amountPaidOnBuildingClaim: Decimal | None = None
    amountPaidOnContentsClaim: Decimal | None = None
    amountPaidOnIncreasedCostOfComplianceClaim: Decimal | None = None
    totalBuildingInsuranceCoverage: Decimal | None = None
    totalContentsInsuranceCoverage: Decimal | None = None


@dataclass(frozen=True)
class Dataset:
    name: str               # CLI name
    entity: str             # OpenFEMA entity; staging.dataset / meta.watermarks key
    version: int
    model: type[BaseModel]
    has_last_refresh: bool  # False: reload-style dataset, no per-record lastRefresh
    min_interval: float     # seconds between requests

    @property
    def path(self) -> str:
        return f"v{self.version}/{self.entity}"


DATASETS = {
    "declarations": Dataset("declarations", "DisasterDeclarationsSummaries", 2, Declaration,
                            True, 1.0),
    # Documented reduced limit for NFIP claims: 100 requests / 5 min -> 3s spacing.
    "claims": Dataset("claims", "NfipClaims", 3, Claim, False, 3.0),
}
