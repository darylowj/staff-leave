// Where the app's database lives. These two values are public by design:
// the database only answers through functions that check who is signed in.
window.LEAVE_CONFIG = {
  url: 'https://bpfqydhjnzojfqhryvik.supabase.co',
  key: 'sb_publishable_NqqJV8u5OJv51SifiHo_yQ_RxRQOE4q'
};
// On this computer for testing, use the local test server instead.
if (['localhost', '127.0.0.1'].includes(location.hostname)) window.LEAVE_CONFIG = { url: location.origin, key: 'local' };
