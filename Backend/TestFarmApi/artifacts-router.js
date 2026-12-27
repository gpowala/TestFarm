const { execSync } = require('child_process');
const fs = require('fs');
const path = require('path');
const { Sequelize } = require('sequelize'); // Add Sequelize import

const express = require('express');
const router = express.Router();

const { appSettings } = require('./appsettings');
const { ArtifactDefinition, Artifact, sequelize } = require('./database');
const { sendTestRunCompletionMessageToTeams } = require('./notifications');
const { withArtifactNotes } = require('./notes');

// A commit message is a few lines of text. Whatever a caller sends is cut to this length, so that a
// pipeline passing a whole changelog by mistake does not put it on every page that shows the build.
const MAX_COMMIT_MESSAGE_LENGTH = 4000;

// The commit message of a build as it is stored: trimmed, null when there is none.
function normalizeCommitMessage(value) {
  if (typeof value !== 'string') {
    return null;
  }

  const message = value.replace(/\r\n/g, '\n').trim();
  return message === '' ? null : message.slice(0, MAX_COMMIT_MESSAGE_LENGTH);
}

router.post('/artifact-definition', async (req, res) => {
  console.log('Creating artifact definition:', req.body);

  const { Name, InstallScript, Tags } = req.body;

  try {
    let artifactDefinition = await ArtifactDefinition.create({
      Name: Name,
      InstallScript: InstallScript,
      Tags: Tags
    });

    res.status(201).json(artifactDefinition);
  } catch (error) {
    res.status(500).json({ error: `Internal Server Error: ${error}` });
  }
});

router.get('/artifact-definition', async (req, res) => {
  const id = req.query.id;

  try {
    if (!id) {
      return res.status(400).json({ error: 'ID parameter is required' });
    }
    
    const artifactDefinition = await ArtifactDefinition.findByPk(id);
    if (!artifactDefinition) {
      return res.status(404).json({ error: 'Artifact definition not found' });
    }
    res.status(200).json(artifactDefinition);
  } catch (error) {
    res.status(500).json({ error: `Internal Server Error: ${error}` });
  }
});

router.get('/artifacts-definitions', async (req, res) => {
  try {
    const artifactDefinitions = await ArtifactDefinition.findAll({
      include: [{
        model: Artifact,
        as: 'Artifacts',
        required: false,
        limit: 1,
        order: [['CreationTimestamp', 'DESC']],
        attributes: ['Id', 'BuildId', 'BuildName', 'Repository', 'Branch', 'Revision', 'CommitMessage', 'CreationTimestamp', 'BuildPageUrl']
      }]
    });
    
    // Add LatestBuild property to each definition
    const response = artifactDefinitions.map(def => {
      const defJson = def.toJSON();
      defJson.LatestBuild = defJson.Artifacts && defJson.Artifacts.length > 0 ? defJson.Artifacts[0] : null;
      return defJson;
    });
    
    res.status(200).json(response);
  } catch (error) {
    res.status(500).json({ error: `Internal Server Error: ${error}` });
  }
});

router.put('/artifact-definition', async (req, res) => {
  const { Id, Name, InstallScript, Tags } = req.body;

  try {
    const artifactDefinition = await ArtifactDefinition.findByPk(Id);
    if (!artifactDefinition) {
      return res.status(404).json({ error: `Artifact definition not found for ID ${Id}` });
    }

    artifactDefinition.Name = Name;
    artifactDefinition.InstallScript = InstallScript;
    artifactDefinition.Tags = Tags;

    await artifactDefinition.save();
    res.status(200).json(artifactDefinition);
  } catch (error) {
    res.status(500).json({ error: `Internal Server Error: ${error}` });
  }
});

router.delete('/artifact-definition', async (req, res) => {
  const { id } = req.query;

  try {
    const artifactDefinition = await ArtifactDefinition.findByPk(id);
    if (!artifactDefinition) {
      return res.status(404).json({ error: 'Artifact definition not found' });
    }

    // Check if there are any artifacts related to this definition
    const relatedArtifactsCount = await Artifact.count({
      where: { ArtifactDefinitionId: id }
    });

    if (relatedArtifactsCount > 0) {
      return res.status(400).json({ 
        error: `Cannot delete artifact definition: ${relatedArtifactsCount} artifact(s) are still associated with it` 
      });
    }

    await artifactDefinition.destroy();
    res.status(204).send();
  } catch (error) {
    res.status(500).json({ error: `Internal Server Error: ${error}` });
  }
});

// Registers a build. CommitMessage is optional: the message of the last commit of Revision, which the
// pipeline that made the build knows (for example `git log -1 --pretty=%B`). It is shown with the build
// wherever the build is listed, so that a run says what change it tested.
router.post('/artifact', async (req, res) => {
  const { ArtifactDefinitionId, BuildId, BuildName, Repository, Branch, Revision, CommitMessage, WorkItemUrl, BuildPageUrl, Tags } = req.body;

  try {
    const artifactDefinition = await ArtifactDefinition.findByPk(ArtifactDefinitionId);
    if (!artifactDefinition) {
      return res.status(404).json({ error: 'Artifact definition not found' });
    }

    const artifact = await Artifact.create({
      ArtifactDefinitionId,
      BuildId,
      BuildName,
      Repository,
      Branch,
      Revision,
      CommitMessage: normalizeCommitMessage(CommitMessage),
      WorkItemUrl,
      BuildPageUrl,
      Tags,
      CreationTimestamp: new Date()
    });

    res.status(201).json(artifact);
  } catch (error) {
    res.status(500).json({ error: `Internal Server Error: ${error}` });
  }
});

router.get('/artifact', async (req, res) => {
  const id = req.query.id;

  try {
    if (!id) {
      return res.status(400).json({ error: 'ID parameter is required' });
    }
    
    const artifact = await Artifact.findByPk(id, {
      include: [{
        model: ArtifactDefinition,
        as: 'ArtifactDefinition'
      }]
    });
    if (!artifact) {
      return res.status(404).json({ error: 'Artifact not found' });
    }
    res.status(200).json(artifact);
  } catch (error) {
    res.status(500).json({ error: `Internal Server Error: ${error}` });
  }
});

router.get('/artifacts', async (req, res) => {
  try {
    const artifacts = await Artifact.findAll();
    res.status(200).json(artifacts);
  } catch (error) {
    res.status(500).json({ error: `Internal Server Error: ${error}` });
  }
});

router.get('/artifacts-by-definition-id', async (req, res) => {
  const id = req.query.id;

  try {
    const artifacts = await Artifact.findAll({
      where: { ArtifactDefinitionId: id }
    });

    res.status(200).json(await withArtifactNotes(artifacts));
  } catch (error) {
    res.status(500).json({ error: `Internal Server Error: ${error}` });
  }
});

module.exports = router;
