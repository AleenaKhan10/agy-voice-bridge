'use strict';

const { extractDriverContext, getCallerId, getDriverId, getSessionId, generateSessionId } = require('../driver');

describe('driver', () => {
  describe('extractDriverContext', () => {
    it('should extract context from driver_id format', () => {
      const body = {
        driver_id: 'D123',
        driver_name: 'John Doe',
        call_type: 'violation',
        violations: [{ type: 'VIOLATION', description: 'Speeding' }],
        custom_rules: 'Be polite',
      };

      const result = extractDriverContext(body);

      expect(result).toEqual({
        driverId: 'D123',
        driverName: 'John Doe',
        callType: 'violation',
        violations: [{ type: 'VIOLATION', description: 'Speeding' }],
        customRules: 'Be polite',
      });
    });

    it('should use defaults for missing fields in driver_id format', () => {
      const body = { driver_id: 'D456' };

      const result = extractDriverContext(body);

      expect(result).toEqual({
        driverId: 'D456',
        driverName: null,
        callType: 'general',
        violations: [],
        customRules: '',
      });
    });

    it('should extract context from drivers array format', () => {
      const body = {
        callType: 'check-in',
        drivers: [
          {
            driverId: 'D789',
            driverName: 'Jane Smith',
            phoneNumber: '+1-555-123-4567',
            violations: { violationDetails: [{ type: 'WARNING', description: 'Late' }] },
            customRules: 'Follow up',
          },
        ],
      };

      const result = extractDriverContext(body);

      expect(result).toEqual({
        driverId: 'D789',
        driverName: 'Jane Smith',
        phoneNumber: '+1-555-123-4567',
        callType: 'check-in',
        violations: [{ type: 'WARNING', description: 'Late' }],
        customRules: 'Follow up',
      });
    });

    it('should return null for empty body', () => {
      expect(extractDriverContext({})).toBe(null);
      expect(extractDriverContext({ drivers: [] })).toBe(null);
    });
  });

  describe('getCallerId', () => {
    it('should extract phone number from driver context', () => {
      const body = {
        drivers: [{ driverId: 'D1', phoneNumber: '+1-555-123-4567' }],
      };
      const req = { headers: {}, ip: '127.0.0.1' };

      expect(getCallerId(req, body)).toBe('15551234567');
    });

    it('should use caller_id from body', () => {
      const body = { caller_id: 'caller-123' };
      const req = { headers: {}, ip: '127.0.0.1' };

      expect(getCallerId(req, body)).toBe('caller-123');
    });

    it('should use conversation_id from body', () => {
      const body = { conversation_id: 'conv-456' };
      const req = { headers: {}, ip: '127.0.0.1' };

      expect(getCallerId(req, body)).toBe('conv-456');
    });

    it('should use x-conversation-id header', () => {
      const body = {};
      const req = { headers: { 'x-conversation-id': 'header-conv' }, ip: '127.0.0.1' };

      expect(getCallerId(req, body)).toBe('header-conv');
    });

    it('should use x-caller-id header', () => {
      const body = {};
      const req = { headers: { 'x-caller-id': 'header-caller' }, ip: '127.0.0.1' };

      expect(getCallerId(req, body)).toBe('header-caller');
    });

    it('should fallback to IP address', () => {
      const body = {};
      const req = { headers: {}, ip: '192.168.1.100' };

      expect(getCallerId(req, body)).toBe('192.168.1.100');
    });

    it('should return unknown as last resort', () => {
      const body = {};
      const req = { headers: {} };

      expect(getCallerId(req, body)).toBe('unknown');
    });
  });

  describe('getDriverId', () => {
    it('should extract driver ID from body context', () => {
      const body = { driver_id: 'D100' };
      const memory = { driver_id: 'D200' };

      expect(getDriverId(body, memory)).toBe('D100');
    });

    it('should fallback to memory driver ID', () => {
      const body = {};
      const memory = { driver_id: 'D200' };

      expect(getDriverId(body, memory)).toBe('D200');
    });

    it('should return null if no driver ID found', () => {
      expect(getDriverId({}, {})).toBe(null);
      expect(getDriverId({}, null)).toBe(null);
    });

    it('should extract driver ID from x-driver-id header when called with req', () => {
      const req = { headers: { 'x-driver-id': 'HDR123' } };
      const body = {};
      const memory = { driver_id: 'D200' };

      // call signature: getDriverId(req, body, memory)
      expect(getDriverId(req, body, memory)).toBe('HDR123');
    });
  });

  describe('generateSessionId', () => {
    it('should generate unique session IDs', () => {
      const id1 = generateSessionId();
      const id2 = generateSessionId();

      expect(id1).toMatch(/^ses_[a-z0-9]+$/);
      expect(id2).toMatch(/^ses_[a-z0-9]+$/);
      expect(id1).not.toBe(id2);
    });
  });

  describe('getSessionId', () => {
    it('should return phone session for driver with phone number', () => {
      const body = {
        drivers: [{ driverId: 'D1', phoneNumber: '+1-555-123-4567' }],
      };
      const req = { headers: {}, ip: '192.168.1.1' };

      const result = getSessionId(req, body);

      expect(result.session_id).toBe('phone_15551234567');
      expect(result.session_type).toBe('phone_call');
    });

    it('should return explicit session_id if provided', () => {
      const body = { session_id: 'my-custom-session' };
      const req = { headers: {}, ip: '192.168.1.1' };

      const result = getSessionId(req, body);

      expect(result.session_id).toBe('my-custom-session');
      expect(result.session_type).toBe('explicit');
    });

    it('should return conversation session for conversation_id', () => {
      const body = { conversation_id: 'conv-abc-123' };
      const req = { headers: {} };

      const result = getSessionId(req, body);

      expect(result.session_id).toBe('conv_conv-abc-123');
      expect(result.session_type).toBe('conversation');
    });

    it('should return conversation session from header', () => {
      const body = {};
      const req = { headers: { 'x-conversation-id': 'header-conv-456' } };

      const result = getSessionId(req, body);

      expect(result.session_id).toBe('conv_header-conv-456');
      expect(result.session_type).toBe('conversation');
    });

    it('should return phone session for phone-like caller_id', () => {
      const body = { caller_id: '+1-800-555-1234' };
      const req = { headers: {} };

      const result = getSessionId(req, body);

      expect(result.session_id).toBe('phone_18005551234');
      expect(result.session_type).toBe('phone_call');
    });

    it('should return caller session for non-phone caller_id', () => {
      const body = { caller_id: 'user-abc-123' };
      const req = { headers: {} };

      const result = getSessionId(req, body);

      expect(result.session_id).toBe('caller_user-abc-123');
      expect(result.session_type).toBe('caller_id');
    });

    it('should return IP session for browser widget', () => {
      const body = {};
      const req = { headers: {}, ip: '203.0.113.50' };

      const result = getSessionId(req, body);

      expect(result.session_id).toBe('ip_203_0_113_50');
      expect(result.session_type).toBe('browser_widget');
    });

    it('should generate session for localhost IP', () => {
      const body = {};
      const req = { headers: {}, ip: '127.0.0.1' };

      const result = getSessionId(req, body);

      expect(result.session_id).toMatch(/^ses_/);
      expect(result.session_type).toBe('generated');
    });

    it('should generate session when no identifiers available', () => {
      const body = {};
      const req = { headers: {} };

      const result = getSessionId(req, body);

      expect(result.session_id).toMatch(/^ses_/);
      expect(result.session_type).toBe('generated');
    });
  });
});
