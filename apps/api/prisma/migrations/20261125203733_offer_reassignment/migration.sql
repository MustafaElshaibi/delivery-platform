-- A released delivery is offered again, so a delivery can have several ACCEPTED offers over
-- time (one per assignment). Exclusivity comes from the conditional assignment (SEARCHING and no
-- courier), one ACTIVE assignment per delivery and one PENDING offer per delivery.
DROP INDEX "delivery_offers_one_accepted_per_delivery";
