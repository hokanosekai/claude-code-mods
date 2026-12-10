import { describe, expect, test } from 'claude-code/testing';
import { redact } from './redact';

describe('redact', () => {
  test('redacts toolbox credential families', () => {
    const secrets = [
      'AKIA1234567890ABCDEF',
      'ghp_' + 'a'.repeat(36),
      'sk_live_' + 'a'.repeat(24),
      'xoxb-' + 'a'.repeat(12),
      'eyJabcdefgh.eyJabcdefgh.abcdefgh',
      'AIza' + 'a'.repeat(35),
      'sk-proj-' + 'a'.repeat(40),
      'sk-ant-' + 'a'.repeat(40),
      '-----BEGIN PRIVATE KEY-----\nsecret-material\n-----END PRIVATE KEY-----',
      'Bearer ' + 'a'.repeat(24),
      'Basic ' + 'a'.repeat(20),
      'password=' + 'a'.repeat(16),
    ];
    const cleaned = redact(secrets.join('\n'));
    for (const secret of secrets) expect(cleaned).not.toContain(secret);
    expect(cleaned).toContain('[REDACTED:aws-key]');
    expect(cleaned).toContain('[REDACTED:github-token]');
    expect(cleaned).toContain('[REDACTED:stripe-key]');
    expect(cleaned).toContain('[REDACTED:slack-token]');
    expect(cleaned).toContain('[REDACTED:jwt]');
    expect(cleaned).toContain('[REDACTED:google-api-key]');
    expect(cleaned).toContain('[REDACTED:openai-key]');
    expect(cleaned).toContain('[REDACTED:anthropic-key]');
    expect(cleaned).toContain('[REDACTED:private-key]');
    expect(cleaned).toContain('[REDACTED:bearer]');
    expect(cleaned).toContain('[REDACTED:basic-auth]');
    expect(cleaned).toContain('[REDACTED:secret]');
  });
});
