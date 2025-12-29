'use strict';

const express = require('express');
const { logger } = require('../services/logger.service');
const { asyncHandler } = require('../middleware');
const { loadRcDirectory } = require('../services');

const router = express.Router();
const log = logger.child({ module: 'directory-routes' });

/**
 * Normalize a string for comparison (lowercase, remove extra spaces)
 * @param {string} str - String to normalize
 * @returns {string}
 */
function normalize(str) {
  if (!str) return '';
  return str.toLowerCase().trim().replace(/\s+/g, ' ');
}

/**
 * Calculate similarity score between two strings (simple fuzzy match)
 * @param {string} a - First string
 * @param {string} b - Second string
 * @returns {number} - Score from 0 to 1
 */
function similarity(a, b) {
  const normA = normalize(a);
  const normB = normalize(b);

  if (normA === normB) return 1;
  if (normA.includes(normB) || normB.includes(normA)) return 0.9;

  // Check if all words in the query appear in the target
  const wordsA = normA.split(' ');
  const wordsB = normB.split(' ');
  const matchedWords = wordsA.filter(word => wordsB.some(w => w.includes(word) || word.includes(w)));

  return matchedWords.length / Math.max(wordsA.length, wordsB.length);
}

/**
 * GET /directory/lookup
 * Lookup a person in the RC directory by name
 * Query params: name (required), fuzzy (optional, default true)
 * Returns: { found: boolean, contact: {...}, matches: [...] }
 */
router.get(
  '/lookup',
  asyncHandler(async function (req, res) {
    const { name, fuzzy = 'true' } = req.query;

    if (!name || name.trim().length === 0) {
      return res.status(400).json({
        error: 'Missing required query parameter: name',
        found: false,
      });
    }

    const searchName = normalize(name);
    log.info({ searchName, fuzzy }, '[DIRECTORY_LOOKUP] Searching for contact');

    // Load directory (cached)
    const directory = await loadRcDirectory();

    if (!directory || directory.length === 0) {
      log.warn('[DIRECTORY_LOOKUP] Directory is empty or unavailable');
      return res.json({
        found: false,
        error: 'Directory unavailable',
        matches: [],
      });
    }

    // Search for matches
    const matches = [];
    let bestMatch = null;
    let bestScore = 0;

    for (const entry of directory) {
      const fullName = entry.name || `${entry.first_name || ''} ${entry.last_name || ''}`.trim();
      const firstName = entry.first_name || '';
      const lastName = entry.last_name || '';

      // Calculate scores for different name variations
      const fullNameScore = similarity(searchName, fullName);
      const firstNameScore = similarity(searchName, firstName);
      const lastNameScore = similarity(searchName, lastName);
      const combinedScore = Math.max(fullNameScore, firstNameScore, lastNameScore);

      if (combinedScore > 0.5 || (fuzzy === 'false' && combinedScore === 1)) {
        const contact = {
          name: fullName,
          first_name: firstName,
          last_name: lastName,
          phone_number: entry.direct_number || null,
          extension: entry.extension || null,
          department: entry.department || null,
          job_title: entry.job_title || null,
          score: combinedScore,
        };

        matches.push(contact);

        if (combinedScore > bestScore) {
          bestScore = combinedScore;
          bestMatch = contact;
        }
      }
    }

    // Sort matches by score descending
    matches.sort((a, b) => b.score - a.score);

    const found = bestMatch !== null && bestScore >= 0.7;

    log.info({
      searchName,
      found,
      matchCount: matches.length,
      bestScore,
      bestMatch: bestMatch ? bestMatch.name : null,
    }, '[DIRECTORY_LOOKUP] Search complete');

    res.json({
      found,
      contact: found ? bestMatch : null,
      phone_number: found ? (bestMatch.phone_number || bestMatch.extension) : null,
      matches: matches.slice(0, 5), // Return top 5 matches
    });
  })
);

/**
 * POST /directory/lookup
 * Lookup a person in the RC directory by name (POST variant for tool calls)
 * Body: { name: string }
 * Returns: { found: boolean, phone_number: string, contact: {...} }
 */
router.post(
  '/lookup',
  asyncHandler(async function (req, res) {
    const { name } = req.body;

    if (!name || name.trim().length === 0) {
      return res.status(400).json({
        error: 'Missing required field: name',
        found: false,
      });
    }

    const searchName = normalize(name);
    log.info({ searchName }, '[DIRECTORY_LOOKUP] POST - Searching for contact');

    // Load directory (cached)
    const directory = await loadRcDirectory();

    if (!directory || directory.length === 0) {
      log.warn('[DIRECTORY_LOOKUP] Directory is empty or unavailable');
      return res.json({
        found: false,
        error: 'Directory unavailable',
      });
    }

    // Search for best match
    let bestMatch = null;
    let bestScore = 0;

    for (const entry of directory) {
      const fullName = entry.name || `${entry.first_name || ''} ${entry.last_name || ''}`.trim();
      const firstName = entry.first_name || '';
      const lastName = entry.last_name || '';

      const fullNameScore = similarity(searchName, fullName);
      const firstNameScore = similarity(searchName, firstName);
      const lastNameScore = similarity(searchName, lastName);
      const combinedScore = Math.max(fullNameScore, firstNameScore, lastNameScore);

      if (combinedScore > bestScore) {
        bestScore = combinedScore;
        bestMatch = {
          name: fullName,
          first_name: firstName,
          last_name: lastName,
          phone_number: entry.direct_number || null,
          extension: entry.extension || null,
          department: entry.department || null,
          job_title: entry.job_title || null,
        };
      }
    }

    const found = bestMatch !== null && bestScore >= 0.6;
    const phoneNumber = found ? (bestMatch.phone_number || bestMatch.extension) : null;

    log.info({
      searchName,
      found,
      bestScore,
      matchedName: bestMatch ? bestMatch.name : null,
      phoneNumber,
    }, '[DIRECTORY_LOOKUP] POST - Search complete');

    res.json({
      found,
      phone_number: phoneNumber,
      contact: found ? bestMatch : null,
      confidence: bestScore,
    });
  })
);

/**
 * GET /directory
 * Get the full directory (for debugging/admin)
 */
router.get(
  '/',
  asyncHandler(async function (req, res) {
    const directory = await loadRcDirectory();

    const formatted = directory.map(entry => ({
      name: entry.name || `${entry.first_name || ''} ${entry.last_name || ''}`.trim(),
      phone_number: entry.direct_number || entry.extension || null,
      department: entry.department || null,
      job_title: entry.job_title || null,
    }));

    res.json({
      count: formatted.length,
      directory: formatted,
    });
  })
);

module.exports = router;
