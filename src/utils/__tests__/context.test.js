'use strict';

const { formatTripContext, formatViolationContext, buildContext } = require('../context');

describe('context', () => {
  describe('formatTripContext', () => {
    it('should format trip data correctly', () => {
      const tripData = {
        pickupCity: 'Chicago',
        deliveryCity: 'Detroit',
        status: 'in_transit',
        location: 'I-94',
        currentSpeed: 65,
        milesLeft: '150',
        truckId: 'T123',
        fuelPercent: '75',
        trailerCheck: '🟢',
        dispatcher: 'Mike',
        etaBuffer: '2 hours',
        deliveryEarliest: '14:00',
        deliveryLatest: '16:00',
        tempSetPoint: '35',
        reeferMode: 'continuous',
        customer: 'Walmart',
        loadedMiles: '320',
      };

      const result = formatTripContext(tripData);

      expect(result).toContain('Chicago → Detroit');
      expect(result).toContain('Status: in_transit');
      expect(result).toContain('Location: I-94');
      expect(result).toContain('Speed: 65mph');
      expect(result).toContain('Miles Left: 150');
      expect(result).toContain('Truck: T123');
      expect(result).toContain('Fuel: 75%');
      expect(result).toContain('Dispatcher: Mike');
    });

    it('should handle trailer check statuses', () => {
      const problem = formatTripContext({ trailerCheck: '🔴' });
      expect(problem).toContain('⚠️ PROBLEM');

      const unknown = formatTripContext({ trailerCheck: '❓' });
      expect(unknown).toContain('Unknown');

      const ok = formatTripContext({ trailerCheck: '🟢' });
      expect(ok).toContain('OK');
    });

    it('should use fallback names for origin/destination', () => {
      const result = formatTripContext({ shipperName: 'ABC Corp', destinationName: 'XYZ Warehouse' });
      expect(result).toContain('ABC Corp → XYZ Warehouse');
    });

    it('should return empty string for null input', () => {
      expect(formatTripContext(null)).toBe('');
      expect(formatTripContext(undefined)).toBe('');
    });
  });

  describe('formatViolationContext', () => {
    it('should format violations correctly', () => {
      const driverContext = {
        callType: 'violation',
        driverName: 'John Doe',
        violations: [
          { type: 'VIOLATION', description: 'Speeding' },
          { type: 'WARNING', description: 'Late arrival' },
        ],
        customRules: 'Be understanding',
      };

      const result = formatViolationContext(driverContext);

      expect(result).toContain('VIOLATION CALL');
      expect(result).toContain('John Doe');
      expect(result).toContain('🔴 VIOLATION: Speeding');
      expect(result).toContain('🟡 WARNING: Late arrival');
      expect(result).toContain('SPECIAL INSTRUCTIONS: Be understanding');
    });

    it('should use driver ID if no name', () => {
      const driverContext = {
        driverId: 'D999',
        violations: [{ type: 'VIOLATION', description: 'Test' }],
      };

      const result = formatViolationContext(driverContext);
      expect(result).toContain('D999');
    });

    it('should return empty string for no violations', () => {
      expect(formatViolationContext({})).toBe('');
      expect(formatViolationContext({ violations: [] })).toBe('');
      expect(formatViolationContext(null)).toBe('');
    });
  });

  describe('buildContext', () => {
    it('should combine all context sources', () => {
      const memory = {
        driver_id: 'D100',
        sessions: [
          {
            exchanges: [
              { user: 'Hello', assistant: 'Hi there' },
              { user: 'Check my trip', assistant: 'You are on route to Detroit' },
            ],
          },
        ],
      };
      const vectorResults = 'Previous violation: Speeding on 01/15/2024';
      const tripData = { pickupCity: 'Chicago', deliveryCity: 'Detroit', status: 'active' };
      const driverContext = {
        violations: [{ type: 'VIOLATION', description: 'Speeding' }],
        driverName: 'Test Driver',
      };

      const result = buildContext(memory, vectorResults, tripData, driverContext);

      expect(result).toContain('VIOLATION: Speeding');
      expect(result).toContain('Chicago → Detroit');
      expect(result).toContain('CALLER MEMORY');
      expect(result).toContain('D100');
      expect(result).toContain('KNOWLEDGE BASE');
      expect(result).toContain('Previous violation');
      expect(result).toContain('[RULES]');
    });

    it('should work with minimal context', () => {
      const result = buildContext(null, null, null, null);
      expect(result).toContain('[RULES]');
    });

    it('should skip empty sections', () => {
      const result = buildContext(null, null, null, null);
      expect(result).not.toContain('CALLER MEMORY');
      expect(result).not.toContain('KNOWLEDGE BASE');
      expect(result).not.toContain('CURRENT TRIP');
    });
  });
});
