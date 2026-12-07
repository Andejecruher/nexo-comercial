\getenv events NEXO_DEV_SEED_EVENTS
SELECT saas.accept_simulated_whatsapp_delivery(:'events'::jsonb);
