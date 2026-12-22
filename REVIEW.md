# Review rules for Holk

Report these as Important, even when small:

- Token or secret handling outside the OS keyring, or a token in config, database or logs.
- A server bind that is not 127.0.0.1, or a request path without the Host and Origin check.
- Hook code that can throw, block or wait on the network.
- A log parser that throws on an unparsable entry instead of skipping it.
- An import of another package's internals, or platform code outside packages/os.
- Regex with nested quantifiers on user or file input, or a regex built from user input.
- Unbounded memory or quadratic work on file or network input.
- Path or symlink traversal. Shell or command injection.
- A test that uses the real home directory, keyring or network.

Keep severity stable. A finding on code that did not change since it was first reported keeps
its first severity, unless you show a new concrete failure scenario.
