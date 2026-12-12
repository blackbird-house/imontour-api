# Secrets

Each deployed environment's secrets, committed **encrypted** with [SOPS](https://github.com/getsops/sops) and [age](https://age-encryption.org): `dev.enc.yaml`, `staging.enc.yaml`, `prod.enc.yaml`. `scripts/aws-secrets.sh <env>` decrypts one and writes it to SSM Parameter Store as SecureStrings under `/imontour/<env>/`, where the functions read them at cold start. Nothing is typed into a console.

`npm test` fails if a file here is not encrypted, or is not one of those three names (`test/scripts/secrets.test.ts`).

## Keys

Two age key pairs: one for dev and staging, one for prod. The private keys are kept in the owner's password manager and in `~/.config/sops/age/keys.txt` (where SOPS looks for them), never in the repo. The public keys go in `/.sops.yaml`, so `sops` knows whom to encrypt for.

```bash
age-keygen   # prints a public key (age1…) and a private key (AGE-SECRET-KEY-…); run it twice
```

## The file

A flat mapping from a parameter name (under `/imontour/<env>/`) to its value, always a string: quote a value YAML would read as a number, like `apple/team-id: '1234567890'`. Only these names are allowed, and each group is all or nothing; leave a group out to keep its feature off.

```yaml
apple/team-id: ABCDE12345          # Sign in with Apple token revoke on DELETE /v1/me
apple/key-id: KEY1234567
apple/private-key: |
  -----BEGIN PRIVATE KEY-----
  …
  -----END PRIVATE KEY-----
apple/client-id: com.example.app
apns/team-id: ABCDE12345           # push notifications
apns/key-id: KEY7654321
apns/private-key: |
  -----BEGIN PRIVATE KEY-----
  …
  -----END PRIVATE KEY-----
apns/topics: com.example.app
admin-api-key: …                   # at least 32 characters; turns on POST /v1/admin/export
```

## Editing and pushing

```bash
sops secrets/dev.enc.yaml                    # opens the decrypted file in $EDITOR, encrypts it again on save
scripts/aws-secrets.sh dev --dry-run         # decrypts and checks, lists the names, calls no AWS API
scripts/aws-secrets.sh dev                   # writes them to SSM (on the stop list: the owner runs it)
```
