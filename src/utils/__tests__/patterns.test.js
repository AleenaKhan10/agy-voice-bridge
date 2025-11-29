'use strict';

const { isUserEnding, detectTripId, needsVectorSearch } = require('../patterns');

describe('patterns', () => {
  describe('isUserEnding', () => {
    it('should return true for goodbye phrases', () => {
      expect(isUserEnding('goodbye')).toBe(true);
      expect(isUserEnding('bye')).toBe(true);
      expect(isUserEnding('bye-bye')).toBe(true);
      expect(isUserEnding('take care')).toBe(true);
      expect(isUserEnding("that's all")).toBe(true);
      expect(isUserEnding("that's it")).toBe(true);
      expect(isUserEnding('all set')).toBe(true);
      expect(isUserEnding("i'm done")).toBe(true);
      expect(isUserEnding('thanks, bye')).toBe(true);
      expect(isUserEnding('10-4')).toBe(true);
      expect(isUserEnding('over and out')).toBe(true);
    });

    it('should be case insensitive', () => {
      expect(isUserEnding('GOODBYE')).toBe(true);
      expect(isUserEnding('Bye')).toBe(true);
      expect(isUserEnding('TAKE CARE')).toBe(true);
    });

    it('should return false for regular messages', () => {
      expect(isUserEnding('hello')).toBe(false);
      expect(isUserEnding('what is my next stop')).toBe(false);
      expect(isUserEnding('check my hours')).toBe(false);
    });

    it('should return false for long messages even with ending words', () => {
      const longMsg = 'a'.repeat(100) + ' goodbye';
      expect(isUserEnding(longMsg)).toBe(false);
    });

    it('should return false for empty or null input', () => {
      expect(isUserEnding('')).toBe(false);
      expect(isUserEnding(null)).toBe(false);
      expect(isUserEnding(undefined)).toBe(false);
    });
  });

  describe('detectTripId', () => {
    it('should detect trip ID from messages', () => {
      const messages = [{ role: 'user', content: 'What about trip TR-1234567890-01?' }];
      expect(detectTripId(messages)).toBe('TR-1234567890-01');
    });

    it('should return uppercase trip ID', () => {
      const messages = [{ role: 'user', content: 'trip tr-1234567890-01 please' }];
      expect(detectTripId(messages)).toBe('TR-1234567890-01');
    });

    it('should find trip ID in any message', () => {
      const messages = [
        { role: 'system', content: 'You are a dispatcher' },
        { role: 'user', content: 'hello' },
        { role: 'assistant', content: 'How can I help?' },
        { role: 'user', content: 'Check TR-9876543210-99' },
      ];
      expect(detectTripId(messages)).toBe('TR-9876543210-99');
    });

    it('should return null if no trip ID found', () => {
      const messages = [
        { role: 'user', content: 'hello' },
        { role: 'assistant', content: 'how can I help' },
      ];
      expect(detectTripId(messages)).toBe(null);
    });

    it('should return null for empty messages', () => {
      expect(detectTripId([])).toBe(null);
    });

    it('should handle messages without content', () => {
      const messages = [{ role: 'user' }];
      expect(detectTripId(messages)).toBe(null);
    });
  });

  describe('needsVectorSearch', () => {
    it('should return true for violation keywords', () => {
      expect(needsVectorSearch('I have a violation on my record')).toBe(true);
      expect(needsVectorSearch('There was an accident yesterday')).toBe(true);
      expect(needsVectorSearch('I had an incident last week')).toBe(true);
    });

    it('should return true for history keywords', () => {
      expect(needsVectorSearch('check my history please')).toBe(true);
      expect(needsVectorSearch('what is my record')).toBe(true);
      expect(needsVectorSearch('any past issues on my account')).toBe(true);
      expect(needsVectorSearch('what was my previous delivery')).toBe(true);
    });

    it('should return true for lookup keywords', () => {
      expect(needsVectorSearch('check my hours for today')).toBe(true);
      expect(needsVectorSearch('look up my deliveries please')).toBe(true);
    });

    it('should return false for short messages', () => {
      expect(needsVectorSearch('violation')).toBe(false);
      expect(needsVectorSearch('check')).toBe(false);
    });

    it('should return false for regular messages', () => {
      expect(needsVectorSearch('hello how are you doing')).toBe(false);
      expect(needsVectorSearch('what is my next stop today')).toBe(false);
    });

    it('should return false for empty or null input', () => {
      expect(needsVectorSearch('')).toBe(false);
      expect(needsVectorSearch(null)).toBe(false);
      expect(needsVectorSearch(undefined)).toBe(false);
    });
  });
});
