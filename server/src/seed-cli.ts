import { openDb } from './db.js';
import { seedDemo } from './seed.js';

const db = openDb(process.env.DATABASE_PATH || 'data/dawrak.db');
console.log(seedDemo(db) ? 'Demo data seeded: عيادة الشفاء (slug: shifa), login demo@dawrak.app / demo1234' : 'Database already has data — nothing seeded.');
