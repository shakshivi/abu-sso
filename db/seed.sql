-- Sample campus service providers (development and tests).
INSERT INTO wallet.service_providers (provider_id, name) VALUES
  ('11111111-1111-4111-8111-111111111111', 'Printing Centre'),
  ('22222222-2222-4222-8222-222222222222', 'Cafeteria'),
  ('33333333-3333-4333-8333-333333333333', 'Library Fines Desk')
ON CONFLICT (provider_id) DO NOTHING;

-- Sample gates (development and tests).
INSERT INTO access.access_locations (name, type)
SELECT 'Hostel A', 'hostel' WHERE NOT EXISTS (SELECT 1 FROM access.access_locations WHERE name = 'Hostel A');
INSERT INTO access.access_locations (name, type)
SELECT 'Main Library', 'library' WHERE NOT EXISTS (SELECT 1 FROM access.access_locations WHERE name = 'Main Library');
