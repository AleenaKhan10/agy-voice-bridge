'use strict';

const { extractDriverContext, getCallerId, getDriverId } = require('../driver');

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
  });
});
