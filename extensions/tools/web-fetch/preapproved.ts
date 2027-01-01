/**
 * Hosts that WebFetch may access without a per-domain permission prompt.
 *
 * Ported from Claude Code's `WebFetchTool/preapproved.ts`: code documentation
 * domains are considered safe enough to skip the confirmation, while any other
 * host is confirmed before fetching (the permission guard checks
 * {@link isPreapprovedHost}).
 *
 * SECURITY WARNING: This list only applies to WebFetch GET requests. It must
 * not be reused for unrestricted network access (POST, uploads, etc.).
 */

export const PREAPPROVED_HOSTS: ReadonlySet<string> = new Set([
  // Anthropic
  "platform.claude.com",
  "code.claude.com",
  "modelcontextprotocol.io",
  "github.com/anthropics",
  "agentskills.io",

  // Top Programming Languages
  "docs.python.org",
  "en.cppreference.com",
  "docs.oracle.com",
  "learn.microsoft.com",
  "developer.mozilla.org",
  "go.dev",
  "pkg.go.dev",
  "www.php.net",
  "docs.swift.org",
  "kotlinlang.org",
  "ruby-doc.org",
  "doc.rust-lang.org",
  "www.typescriptlang.org",

  // Web & JavaScript Frameworks/Libraries
  "react.dev",
  "angular.io",
  "vuejs.org",
  "nextjs.org",
  "expressjs.com",
  "nodejs.org",
  "bun.sh",
  "jquery.com",
  "getbootstrap.com",
  "tailwindcss.com",
  "d3js.org",
  "threejs.org",
  "redux.js.org",
  "webpack.js.org",
  "jestjs.io",
  "reactrouter.com",

  // Python Frameworks & Libraries
  "docs.djangoproject.com",
  "flask.palletsprojects.com",
  "fastapi.tiangolo.com",
  "pandas.pydata.org",
  "numpy.org",
  "www.tensorflow.org",
  "pytorch.org",
  "scikit-learn.org",
  "matplotlib.org",
  "requests.readthedocs.io",
  "jupyter.org",

  // PHP Frameworks
  "laravel.com",
  "symfony.com",
  "wordpress.org",

  // Java Frameworks & Libraries
  "docs.spring.io",
  "hibernate.org",
  "tomcat.apache.org",
  "gradle.org",
  "maven.apache.org",

  // .NET & C# Frameworks
  "asp.net",
  "dotnet.microsoft.com",
  "nuget.org",
  "blazor.net",

  // Mobile Development
  "reactnative.dev",
  "docs.flutter.dev",
  "developer.apple.com",
  "developer.android.com",

  // Data Science & Machine Learning
  "keras.io",
  "spark.apache.org",
  "huggingface.co",
  "www.kaggle.com",

  // Databases
  "www.mongodb.com",
  "redis.io",
  "www.postgresql.org",
  "dev.mysql.com",
  "www.sqlite.org",
  "graphql.org",
  "prisma.io",

  // Cloud & DevOps
  "docs.aws.amazon.com",
  "cloud.google.com",
  "kubernetes.io",
  "www.docker.com",
  "www.terraform.io",
  "www.ansible.com",
  "vercel.com/docs",
  "docs.netlify.com",
  "devcenter.heroku.com",

  // Testing & Monitoring
  "cypress.io",
  "selenium.dev",

  // Game Development
  "docs.unity.com",
  "docs.unrealengine.com",

  // Other Essential Tools
  "git-scm.com",
  "nginx.org",
  "httpd.apache.org",
]);

// Split once at module load so lookups are O(1) Set.has() for the
// hostname-only case, falling back to a small per-host path-prefix list for
// the handful of path-scoped entries (e.g. "github.com/anthropics").
const { HOSTNAME_ONLY, PATH_PREFIXES } = (() => {
  const hosts = new Set<string>();
  const paths = new Map<string, string[]>();
  for (const entry of PREAPPROVED_HOSTS) {
    const slash = entry.indexOf("/");
    if (slash === -1) {
      hosts.add(entry);
    } else {
      const host = entry.slice(0, slash);
      const path = entry.slice(slash);
      const prefixes = paths.get(host);
      if (prefixes) prefixes.push(path);
      else paths.set(host, [path]);
    }
  }
  return { HOSTNAME_ONLY: hosts, PATH_PREFIXES: paths };
})();

export function isPreapprovedHost(hostname: string, pathname: string): boolean {
  const host = hostname.toLowerCase();
  if (HOSTNAME_ONLY.has(host)) return true;
  const prefixes = PATH_PREFIXES.get(host);
  if (prefixes) {
    for (const prefix of prefixes) {
      // Enforce path segment boundaries: "/anthropics" must not match
      // "/anthropics-evil/malware". Only exact match or a "/" after the
      // prefix is allowed.
      if (pathname === prefix || pathname.startsWith(`${prefix}/`)) return true;
    }
  }
  return false;
}
