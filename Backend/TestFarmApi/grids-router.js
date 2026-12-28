const { sequelize, Grid, Host } = require('./database');
const { recoverJobsOfRestartedHost } = require('./tests-completion');
const { normalizeMaxParallelTests, heldJobsOfHosts } = require('./parallel-tests');
const { normalizeAgentFeatures } = require('./run-preparations');
const express = require('express');
const router = express.Router();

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
 *               MaxParallelTests:
 *                 type: integer
 *                 description: How many tests of one run the host may execute at once (default 1)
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
router.post('/register-host', async (req, res) => {
    try {
      const { GridName, Type, Hostname, Cores, RAM } = req.body;

      // How many tests of one run the agent may execute at once, as it is configured. An agent that
      // predates this says nothing and keeps running one test at a time.
      const maxParallelTests = normalizeMaxParallelTests(req.body.MaxParallelTests);
      // What the agent can do beyond tests and benchmarks ('prepare': take part in a client-server run).
      const agentFeatures = normalizeAgentFeatures(req.body.AgentFeatures);
  
      let grid = await Grid.findOne({ where: { Name: GridName } });
      if (!grid) {
          grid = await Grid.create({
              Name: GridName,
              CreationTimestamp: new Date(),
              LastUpdateTimestamp: new Date()
          });
      }
  
      // TODO: Check if hosts have the same capabilities (type, cores, RAM) and are on the same grid and update the existing host instead of creating a new one
      let host = await Host.findOne({ where: { Hostname: Hostname } });
      if (!host) {
        host = await Host.create({
          GridId: grid.Id,
          Type: Type,
          Status: "Waiting for tests...",
          Hostname: Hostname,
          Cores: Cores,
          RAM: RAM,
          MaxParallelTests: maxParallelTests,
          AgentFeatures: agentFeatures,
          CreationTimestamp: new Date(),
          LastUpdateTimestamp: new Date()
        });
      } else if (host.MaxParallelTests !== maxParallelTests || (host.AgentFeatures || null) !== agentFeatures) {
        // The agent's configuration was changed, or the agent was updated, and it restarted: the row of
        // a host that never unregistered (it crashed, or the machine was switched off) must not keep
        // what the old agent said.
        host.MaxParallelTests = maxParallelTests;
        host.AgentFeatures = agentFeatures;
        await host.save();
      }
      
      // An agent registers when it starts, so whatever this host was doing before is lost: the process that
      // would have reported the result is gone. Close the test it was running and give back the job it had
      // only reserved. Registration itself must never fail because of this.
      try {
        const recovered = await recoverJobsOfRestartedHost(Hostname, GridName);
        if (recovered.closedTests > 0 || recovered.requeuedJobs > 0) {
          console.log(`Host ${Hostname} registered again: closed ${recovered.closedTests} test(s) it was running, requeued ${recovered.requeuedJobs} job(s) it had reserved.`);
        }
      } catch (recoveryError) {
        console.error(`Error recovering jobs of host ${Hostname}:`, recoveryError);
      }

      res.status(201).json(host);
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
  router.get('/unregister-host', async (req, res) => {
    try {
      const { Id } = req.query;
  
      const host = await Host.findByPk(Id);
      if (!host) {
        return res.status(404).json({ error: 'Host not found' });
      }
  
      const gridId = host.GridId;
  
      await host.destroy();
  
      const remainingHosts = await Host.count({ where: { GridId: gridId } });
  
      if (remainingHosts === 0) {
        await Grid.destroy({ where: { Id: gridId } });
      }
  
      res.status(200).json({ message: 'Host unregistered successfully' });
    } catch (error) {
      console.error('Error unregistering host:', error);
      res.status(500).json({ error: 'Internal Server Error' });
    }
  });
  
  /**
   * @swagger
   * /update-host-status:
   *   post:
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
  router.post('/update-host-status', async (req, res) => {
    try {
      const { Id, Status } = req.body;

      const host = await Host.findByPk(Id);
      if (!host) {
        return res.status(404).json({ error: 'Host not found' });
      }

      const grid = await Grid.findByPk(host.GridId);
      if (!grid) {
        return res.status(404).json({ error: 'Parent grid not found' });
      }

      host.Status = Status;
      host.LastUpdateTimestamp = new Date();
      await host.save();

      grid.LastUpdateTimestamp = new Date();
      await grid.save();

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
  router.get('/grids', async (req, res) => {
    try {
      const grids = await Grid.findAll({
        include: [{
          model: Host,
          as: 'Hosts'
        }]
      });

      // Each host with how many jobs it holds right now (RunningJobs), beside how many tests it may
      // execute at once (MaxParallelTests).
      const heldJobs = await heldJobsOfHosts(grids.flatMap(grid => grid.Hosts.map(host => host.Hostname)));

      res.status(200).json(grids.map(grid => ({
        ...grid.toJSON(),
        Hosts: grid.Hosts.map(host => ({ ...host.toJSON(), RunningJobs: heldJobs.get(host.Hostname) || 0 }))
      })));
    } catch (error) {
      console.error('Error fetching grids with hosts:', error);
      res.status(500).json({ error: 'Internal Server Error' });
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
   *         MaxParallelTests:
   *           type: integer
   *           description: How many tests of one run the host may execute at once
   *         RunningJobs:
   *           type: integer
   *           description: How many jobs the host holds right now (in the list of grids)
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