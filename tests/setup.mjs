// Tests that open the store directly must never touch a real database.
process.env.DB_FILE = ":memory:";
delete process.env.DATABASE_URL;

delete process.env.ANTHROPIC_API_KEY;
delete process.env.TEST_URL;
