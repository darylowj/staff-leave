// Where the app's database lives. These two values are public by design:
// the database only answers through functions that check who is signed in.
window.LEAVE_CONFIG = {
  url: 'https://bpfqydhjnzojfqhryvik.supabase.co',
  key: 'PASTE_SUPABASE_PUBLISHABLE_KEY'
};
// On this computer for testing, use the local test server instead.
if (['localhost', '127.0.0.1'].includes(location.hostname)) window.LEAVE_CONFIG = { url: location.origin, key: 'local' };
