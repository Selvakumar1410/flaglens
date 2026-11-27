"""
Sample Python microservice demonstrating FlagLens multi-language Flagsmith SDK scanning.
"""

from flagsmith import Flagsmith


def evaluate_checkout(flagsmith_client: Flagsmith, user_id: str) -> dict:
    flags = flagsmith_client.get_identity_flags(identifier=user_id)

    promo_banner = flags.get_feature_value("holiday_promo_banner")
    if flags.has_feature("new_checkout_flow"):
        return {"checkout_version": "express_v2", "promo": promo_banner}

    return {"checkout_version": "legacy_v1", "promo": promo_banner}

