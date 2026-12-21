/*
  GradKit optional service configuration.
  The app runs in local mode with these values left empty.

  Supabase cloud sync:
    1. Create a Supabase project.
    2. Copy the Project URL and anon/public key from Project Settings -> API.
    3. Paste them below (the anon key is designed to be public; protect data with RLS).
    4. Run supabase-schema.sql in the Supabase SQL Editor.

  C++ / Java compiler:
    Configure JUDGE0_API_URL to point to a Judge0-compatible API or, preferably,
    your own serverless proxy. Do not put a private API key in this browser file:
    all values here are visible to visitors. If you use a public RapidAPI key,
    restrict it in the provider dashboard and expect it to be visible.
*/
window.GRADKIT_CONFIG = {
  supabaseUrl: '',
  supabaseAnonKey: '',

  // Example: https://your-compiler-proxy.example.com
  // The application appends /submissions?base64_encoded=true&wait=true
  // Public Piston endpoint (no key); replace with your own Judge0-compatible
  // endpoint for production deployments or higher usage.
  judge0ApiUrl: 'https://emkc.org/api/v2/piston',
  judge0ApiKey: '',
  judge0Host: '',
  judge0CppLanguageId: 54,
  judge0JavaLanguageId: 62
};
