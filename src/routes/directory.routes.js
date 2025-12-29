'use strict';

const express = require('express');
const { logger } = require('../services/logger.service');
const { asyncHandler } = require('../middleware');
const { loadRcDirectory } = require('../services');

const router = express.Router();
const log = logger.child({ module: 'directory-routes' });

/**
 * Department configuration with main line numbers and keywords
 */
const DEPARTMENTS = {
  BILLING: {
    name: 'Billing & Accounting',
    phone: '+13122242402',
    keywords: [
      'billing', 'accounting', 'accounts', 'payment', 'invoice', 'money',
      'factoring', 'comcheck', 'lumper', 'detention pay', 'accessorial',
      'receivables', 'payables',
    ],
  },
  DISPATCH: {
    name: 'Dispatch',
    phone: '+12243425542',
    keywords: [
      'dispatch', 'shipment', 'delivery', 'load', 'freight', 'tracking',
      'eta', 'pickup', 'driver assignment', 'route', 'broker', 'shipper',
      'receiver', 'appointment', 'reschedule', 'delay',
    ],
  },
  MAINTENANCE: {
    name: 'Maintenance',
    phone: '+12243425588',
    keywords: [
      'maintenance', 'repair', 'breakdown', 'truck', 'tractor', 'trailer',
      'reefer', 'refrigeration unit', 'tire', 'shop', 'service', 'mechanical',
      'equipment issue',
    ],
  },
  SAFETY: {
    name: 'Safety',
    phone: '+16306338559',
    keywords: [
      'safety', 'compliance', 'dot', 'regulation', 'training', 'accident',
      'incident', 'violation', 'inspection', 'drug test', 'injury',
      'hours of service', 'logbook',
    ],
  },
  AFTERHOURS: {
    name: 'After Hours',
    phone: '+12243425585',
    keywords: [
      'after hours', 'afterhours', 'emergency', 'night support', 'weekend',
      'office closed',
    ],
  },
  RECRUITING: {
    name: 'Recruiting',
    phone: '+18006668329',
    keywords: [
      'recruiting', 'hiring', 'job', 'career', 'driver position', 'employment',
      'apply', 'application', 'cdl', 'owner operator', 'company driver',
    ],
  },
  CEO: {
    name: 'CEO / Executive',
    phone: '+16305866349',
    keywords: [
      'ceo', 'executive', 'owner', 'management', 'corporate', 'escalation',
    ],
  },
};

/**
 * Check if search query matches a department keyword
 * @param {string} query - Normalized search query
 * @returns {Object|null} - Department info or null
 */
function matchDepartment(query) {
  for (const [key, dept] of Object.entries(DEPARTMENTS)) {
    for (const keyword of dept.keywords) {
      if (query.includes(keyword) || keyword.includes(query)) {
        return {
          type: 'department',
          key: key,
          name: dept.name,
          phone_number: dept.phone,
        };
      }
    }
  }
  return null;
}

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
 * Lookup a person or department in the RC directory by name/keyword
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

    // Check department keywords first
    const deptMatch = matchDepartment(searchName);
    if (deptMatch) {
      log.info({
        searchName,
        found: true,
        type: 'department',
        department: deptMatch.name,
        phone: deptMatch.phone_number,
      }, '[DIRECTORY_LOOKUP] Department keyword matched');

      return res.json({
        found: true,
        contact: {
          name: deptMatch.name,
          department: deptMatch.name,
          job_title: 'Department Main Line',
          phone_number: deptMatch.phone_number,
        },
        phone_number: deptMatch.phone_number,
        matches: [{
          name: deptMatch.name,
          department: deptMatch.name,
          job_title: 'Department Main Line',
          phone_number: deptMatch.phone_number,
          score: 1,
        }],
      });
    }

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

    // Search for matches in individual contacts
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
 * Lookup a person or department in the RC directory by name/keyword (POST variant for tool calls)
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

    // Check department keywords first
    const deptMatch = matchDepartment(searchName);
    if (deptMatch) {
      log.info({
        searchName,
        found: true,
        type: 'department',
        department: deptMatch.name,
        phone: deptMatch.phone_number,
      }, '[DIRECTORY_LOOKUP] POST - Department keyword matched');

      return res.json({
        found: true,
        phone_number: deptMatch.phone_number,
        contact: {
          name: deptMatch.name,
          department: deptMatch.name,
          job_title: 'Department Main Line',
          phone_number: deptMatch.phone_number,
        },
        confidence: 1,
      });
    }

    // Load directory (cached)
    const directory = await loadRcDirectory();

    if (!directory || directory.length === 0) {
      log.warn('[DIRECTORY_LOOKUP] Directory is empty or unavailable');
      return res.json({
        found: false,
        error: 'Directory unavailable',
      });
    }

    // Search for best match in individual contacts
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
