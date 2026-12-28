const { execSync } = require('child_process');
const fs = require('fs');
const path = require('path');
const { sequelize, Grid, Host, Repository } = require('./database');
const { appSettings } = require('./appsettings');
const { DEFAULT_BRANCH, BranchError, normalizeBranchName, redactRepositorySecrets } = require('./tests-repository');
const { listBranches, listTests, withLastResults } = require('./repository-catalog');
const { withTags } = require('./tests-tags');
const { NOTE_SUBJECT_TEST, currentNotesOf } = require('./notes');
const { workItemsOfTests } = require('./work-items');
const express = require('express');
const router = express.Router();

cloneSparseRepository = (repository, localRepositoryDir) => {
  if (!fs.existsSync(localRepositoryDir))
    fs.mkdirSync(localRepositoryDir, { recursive: true });

  let connectionString = `https://${repository.User}:${repository.Token}@${repository.Url.replace(/^https?:\/\//, '')}`;
  execSync(`git_clone_sparse.bat "${connectionString}" "${localRepositoryDir}" "testfarm"`, { stdio: 'pipe' });
}

requireFileExists = (filePath) => {
  if (!fs.existsSync(filePath))
    throw Error(`${filePath} file not found in repository`);
}

requireRepositoryExists = (repository) => {
  if (repository == null)
    throw Error('Repository does not exist');
}

/**
 * @swagger
 * /register-host:
 *   post:
 *     summary: Register a new host
 *     tags: [Hosts]
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required:
 *               - GridName
 *               - Type
 *               - Hostname
 *               - Cores
 *             properties:
 *               GridName:
 *                 type: string
 *               Type:
 *                 type: string
 *               Hostname:
 *                 type: string
 *               Cores:
 *                 type: integer
 *               RAM:
 *                 type: integer
 *     responses:
 *       201:
 *         description: Created
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/Host'
 *       500:
 *         description: Internal Server Error
 */
router.post('/add-repository', async (req, res) => {
    try {
      const { name, url, user, token } = req.body;
      console.log(req.body);
  
      let repository = await Repository.findOne({ where: { Name: name } });
      if (!repository) {
          repository = await Repository.create({
              Name: name,
              Url: url,
              User: user,
              Token: token,
              IsActive: true
          });
      }
      
      res.status(201).json(repository);
    } catch (error) {
      console.error('Error creating host:', error);
      res.status(500).json({ error: 'Internal Server Error' });
    }
  });
  
  /**
   * @swagger
   * /unregister-host:
   *   get:
   *     summary: Unregister a host
   *     tags: [Hosts]
   *     parameters:
   *       - in: query
   *         name: Id
   *         required: true
   *         schema:
   *           type: integer
   *         description: The ID of the host to unregister
   *     responses:
   *       200:
   *         description: Host unregistered successfully
   *       404:
   *         description: Host not found
   *       500:
   *         description: Internal Server Error
   */
  router.get('/remove-repository', async (req, res) => {
    try {
      const { id } = req.query;
  
      const repository = await Repository.findByPk(id);
      if (!repository) {
        return res.status(404).json({ error: 'Repository not found' });
      } else {
        await repository.destroy();
        res.status(200).json({ message: 'Repository removed successfully' });
      }
      
    } catch (error) {
      console.error('Error removing repository:', error);
      res.status(500).json({ error: 'Internal Server Error' });
    }
  });
  
  /**
   * @swagger
   * /update-host-status:
   *   put:
   *     summary: Update host status
   *     tags: [Hosts]
   *     requestBody:
   *       required: true
   *       content:
   *         application/json:
   *           schema:
   *             type: object
   *             required:
   *               - Id
   *               - Status
   *             properties:
   *               Id:
   *                 type: integer
   *               Status:
   *                 type: string
   *     responses:
   *       200:
   *         description: Host status updated successfully
   *         content:
   *           application/json:
   *             schema:
   *               $ref: '#/components/schemas/Host'
   *       404:
   *         description: Host not found
   *       500:
   *         description: Internal Server Error
   */
  router.put('/update-repository', async (req, res) => {
    try {
      const { id, name, url, user, token } = req.body;
  
      const host = await Host.findByPk(Id);
      if (!host) {
        return res.status(404).json({ error: 'Host not found' });
      }
  
      host.Status = Status;
      host.LastUpdateTimestamp = new Date();
      await host.save();
  
      res.status(200).json({ message: 'Host status updated successfully', host });
    } catch (error) {
      console.error('Error updating host status:', error);
      res.status(500).json({ error: 'Internal Server Error' });
    }
  });
  
  /**
   * @swagger
   * /grids:
   *   get:
   *     summary: Get all grids with related hosts data
   *     tags: [Grids]
   *     responses:
   *       200:
   *         description: Successfully retrieved grids with hosts
   *         content:
   *           application/json:
   *             schema:
   *               type: array
   *               items:
   *                 $ref: '#/components/schemas/GridWithHosts'
   *       500:
   *         description: Internal Server Error
   */
  router.get('/repositories', async (req, res) => {
    try {
      const { name } = req.query;
      let whereClause = {};
      
      if (name) {
        whereClause.Name = name;
      }

      const repositories = await Repository.findAll({
        where: whereClause
      });
      res.status(200).json(repositories);
    } catch (error) {
      console.error('Error fetching repositories:', error);
      res.status(500).json({ error: 'Internal Server Error' });
    }
  });

  // Branches of a repository and the commit each points at, the default branch first. Asked from the
  // remote directly - no clone - so it is fast enough to fill a branch picker.
  router.get('/repository-branches', async (req, res) => {
    const { name } = req.query;

    if (!name) {
      return res.status(400).json({ error: 'Repository name is required' });
    }

    let repository = null;
    try {
      repository = await Repository.findOne({ where: { Name: name } });
      if (!repository) {
        return res.status(404).json({ error: `Repository "${name}" does not exist.` });
      }

      const { defaultBranch, branches } = await listBranches(repository);

      res.status(200).json({ repositoryName: repository.Name, defaultBranch, branches });
    } catch (error) {
      const details = redactRepositorySecrets(error.message, repository);
      console.error('Error fetching repository branches:', details);
      res.status(500).json({ error: 'Internal Server Error', details });
    }
  });

  // Tests of a repository on a branch: every test.testfarm found there, with what TestFarm knows about
  // the test (its id, its tags and its most recent result). Without `branch` the repository's default branch is used.
  //
  // The list is read from a clone the first time a commit is asked for and from memory afterwards (see
  // repository-catalog.js), so the first request for a new commit takes as long as a clone.
  router.get('/repository-tests', async (req, res) => {
    const { name } = req.query;

    if (!name) {
      return res.status(400).json({ error: 'Repository name is required' });
    }

    let repository = null;
    try {
      repository = await Repository.findOne({ where: { Name: name } });
      if (!repository) {
        return res.status(404).json({ error: `Repository "${name}" does not exist.` });
      }

      let branch;
      if (req.query.branch === undefined || String(req.query.branch).trim() === '') {
        branch = (await listBranches(repository)).defaultBranch || DEFAULT_BRANCH;
      } else {
        branch = normalizeBranchName(req.query.branch);
      }

      const { revision, tests } = await listTests(repository, branch);
      const tagged = await withTags(await withLastResults(repository.Name, tests));

      // What people attached to the tests TestFarm knows: a note and links to work items.
      const knownIds = tagged.map(test => test.testId).filter(id => id !== null && id !== undefined);
      const notes = await currentNotesOf(NOTE_SUBJECT_TEST, knownIds);
      const workItems = await workItemsOfTests(knownIds);
      const listed = tagged.map(test => ({
        ...test,
        note: notes.get(test.testId) || null,
        workItems: workItems.get(test.testId) ?? []
      }));

      res.status(200).json({
        repositoryName: repository.Name,
        branch,
        revision,
        tests: listed
      });
    } catch (error) {
      if (error instanceof BranchError) {
        return res.status(400).json({ error: error.message });
      }
      // A failed git command carries the clone URL (with the repository token) in its message.
      const details = redactRepositorySecrets(error.message, repository);
      console.error('Error fetching repository tests:', details);
      res.status(500).json({ error: 'Internal Server Error', details });
    }
  });
  
  /**
   * @swagger
   * components:
   *   schemas:
   *     Host:
   *       type: object
   *       required:
   *         - Id
   *         - GridId
   *         - Type
   *         - Status
   *         - Hostname
   *         - Cores
   *         - CreationTimestamp
   *         - LastUpdateTimestamp
   *       properties:
   *         Id:
   *           type: integer
   *         GridId:
   *           type: integer
   *         Type:
   *           type: string
   *         Status:
   *           type: string
   *         Hostname:
   *           type: string
   *         Cores:
   *           type: integer
   *         RAM:
   *           type: integer
   *         CreationTimestamp:
   *           type: string
   *           format: date-time
   *         LastUpdateTimestamp:
   *           type: string
   *           format: date-time
   *     GridWithHosts:
   *       type: object
   *       properties:
   *         Id:
   *           type: integer
   *         Name:
   *           type: string
   *         CreationTimestamp:
   *           type: string
   *           format: date-time
   *         LastUpdateTimestamp:
   *           type: string
   *           format: date-time
   *         Hosts:
   *           type: array
   *           items:
   *             $ref: '#/components/schemas/Host'
   */

  module.exports = router;