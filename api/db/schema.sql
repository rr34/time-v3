/*M!999999\- enable the sandbox mode */ 
-- MariaDB dump 10.19  Distrib 10.11.14-MariaDB, for debian-linux-gnu (x86_64)
--
-- Host: localhost    Database: awim
-- ------------------------------------------------------
-- Server version	10.11.14-MariaDB-0ubuntu0.24.04.1

/*!40101 SET @OLD_CHARACTER_SET_CLIENT=@@CHARACTER_SET_CLIENT */;
/*!40101 SET @OLD_CHARACTER_SET_RESULTS=@@CHARACTER_SET_RESULTS */;
/*!40101 SET @OLD_COLLATION_CONNECTION=@@COLLATION_CONNECTION */;
/*!40101 SET NAMES utf8mb4 */;
/*!40103 SET @OLD_TIME_ZONE=@@TIME_ZONE */;
/*!40103 SET TIME_ZONE='+00:00' */;
/*!40014 SET @OLD_UNIQUE_CHECKS=@@UNIQUE_CHECKS, UNIQUE_CHECKS=0 */;
/*!40014 SET @OLD_FOREIGN_KEY_CHECKS=@@FOREIGN_KEY_CHECKS, FOREIGN_KEY_CHECKS=0 */;
/*!40101 SET @OLD_SQL_MODE=@@SQL_MODE, SQL_MODE='NO_AUTO_VALUE_ON_ZERO' */;
/*!40111 SET @OLD_SQL_NOTES=@@SQL_NOTES, SQL_NOTES=0 */;

--
-- Table structure for table `bright_star_catalogue`
--

DROP TABLE IF EXISTS `bright_star_catalogue`;
/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!40101 SET character_set_client = utf8mb4 */;
CREATE TABLE `bright_star_catalogue` (
  `HarvardRevised` int(11) NOT NULL,
  `ReadableName` varchar(100) DEFAULT NULL,
  `RA` double DEFAULT NULL,
  `Declination` double DEFAULT NULL,
  `Distance` float DEFAULT NULL,
  `VisualMagnitude` double DEFAULT NULL,
  `MagRankAll` int(5) DEFAULT NULL,
  `ConstellationFullName` varchar(100) DEFAULT NULL,
  `ConstellationAbbreviation` varchar(10) DEFAULT NULL,
  `MagRankConstellation` int(5) DEFAULT NULL,
  `GreekLetter` varchar(50) DEFAULT NULL,
  `GreekLetterSort` int(11) DEFAULT NULL,
  `FullNameText` varchar(50) DEFAULT NULL,
  `SAO` int(11) DEFAULT NULL,
  PRIMARY KEY (`HarvardRevised`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;
/*!40101 SET character_set_client = @saved_cs_client */;

--
-- Table structure for table `bsc_remarks`
--

DROP TABLE IF EXISTS `bsc_remarks`;
/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!40101 SET character_set_client = utf8mb4 */;
CREATE TABLE `bsc_remarks` (
  `HR` int(11) DEFAULT NULL,
  `Count` varchar(50) DEFAULT NULL,
  `Category` varchar(50) DEFAULT NULL,
  `Remark` varchar(128) DEFAULT NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;
/*!40101 SET character_set_client = @saved_cs_client */;

--
-- Table structure for table `cache_astrodata`
--

DROP TABLE IF EXISTS `cache_astrodata`;
/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!40101 SET character_set_client = utf8mb4 */;
CREATE TABLE `cache_astrodata` (
  `SchemaVersion` smallint(6) NOT NULL,
  `LocationID` int(11) NOT NULL,
  `CacheType` enum('sunmoon_details','astrodata') NOT NULL,
  `ChunkStartUTC` datetime NOT NULL,
  `StepSeconds` smallint(6) NOT NULL,
  `MomentsCount` int(11) NOT NULL,
  `CachedData` longtext DEFAULT NULL,
  `MomentCreated` datetime NOT NULL DEFAULT current_timestamp(),
  `CacheNote` text DEFAULT NULL,
  PRIMARY KEY (`LocationID`,`CacheType`,`ChunkStartUTC`,`SchemaVersion`),
  CONSTRAINT `cache_astrodata_locations_FK` FOREIGN KEY (`LocationID`) REFERENCES `locations` (`loc_id`) ON UPDATE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;
/*!40101 SET character_set_client = @saved_cs_client */;

--
-- Table structure for table `cache_daily_events`
--

DROP TABLE IF EXISTS `cache_daily_events`;
/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!40101 SET character_set_client = utf8mb4 */;
CREATE TABLE `cache_daily_events` (
  `LocationID` int(11) DEFAULT NULL COMMENT 'NULL for fullmoon and newmoon event types',
  `EventType` enum('midnight','sunrise','sunset','bmat','bmnt','bmct','noon','eect','eent','eeat','riseplus6deg','setminus6deg','fullmoon','newmoon','moonrise','moonset') NOT NULL,
  `MomentEvent` datetime NOT NULL,
  `EventBody` enum('sun','moon') DEFAULT NULL,
  `EventAzimuth` float DEFAULT NULL,
  `EventArtifae` float DEFAULT NULL,
  `EventMoonPhaseAngle` float DEFAULT NULL COMMENT 'NULL for all but fullmoon and newmoon event types',
  `event_id` int(11) NOT NULL AUTO_INCREMENT,
  PRIMARY KEY (`event_id`),
  KEY `cache_daily_events_LocationID_IDX` (`LocationID`,`EventType`,`MomentEvent`) USING BTREE,
  CONSTRAINT `cache_daily_events_locations_FK` FOREIGN KEY (`LocationID`) REFERENCES `locations` (`loc_id`) ON UPDATE CASCADE
) ENGINE=InnoDB AUTO_INCREMENT=38655 DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;
/*!40101 SET character_set_client = @saved_cs_client */;

--
-- Table structure for table `locations`
--

DROP TABLE IF EXISTS `locations`;
/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!40101 SET character_set_client = utf8mb4 */;
CREATE TABLE `locations` (
  `LocationName` varchar(255) DEFAULT NULL,
  `LocationType` enum('town_square','auto_cluster') NOT NULL,
  `CenterLatitude` double DEFAULT NULL,
  `CenterLongitude` double DEFAULT NULL,
  `loc_id` int(11) NOT NULL AUTO_INCREMENT,
  PRIMARY KEY (`loc_id`)
) ENGINE=InnoDB AUTO_INCREMENT=13 DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;
/*!40101 SET character_set_client = @saved_cs_client */;

--
-- Table structure for table `photos_awim`
--

DROP TABLE IF EXISTS `photos_awim`;
/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!40101 SET character_set_client = utf8mb4 */;
CREATE TABLE `photos_awim` (
  `LocationID` int(11) DEFAULT NULL COMMENT 'The geographic point to be used for astronomical data calculation later.',
  `CamTimeError` int(11) DEFAULT NULL COMMENT 'User enters offset of camera time relative to the computer time in seconds.',
  `SiteName` varchar(100) DEFAULT NULL COMMENT 'User-identifiable name of the site, like so-and-so''s house.',
  `PointName` varchar(100) DEFAULT NULL COMMENT 'User-identifiable description of exactly where standing to use for exact reference to the sky. So natural reading of these fields reads "At [SiteName] in [Location] standing at [PointName]"',
  `CamFilename` varchar(100) DEFAULT NULL COMMENT 'To be JSON stored in longtext. Identifies the resulting image. Must account for multiple images because of HDR bracketing common with this type of photo.',
  `AzSource` varchar(100) DEFAULT NULL COMMENT 'How we are going to calculate azimuth. Convert to enum and derive from actual values in DB. Can condense them for better enum.',
  `AzRefObjName` varchar(100) DEFAULT NULL COMMENT 'AzRefObj_ prefix means data used to reference from an object. Add the _ while we''re at it to all the AzRefObj_ field names.',
  `AzRefObjAzType` varchar(100) DEFAULT NULL COMMENT 'Rename to AzRefObjShape. Number of sides we are going to snap to. rectangle is 4, line is 2 etc.',
  `AzRefObjGuessAz` float DEFAULT NULL COMMENT 'User''s guess of direction to id which side orientation starts from. Guess because user may not know actual object orientation when guess is made.',
  `AzRefObjOrientation` float DEFAULT NULL COMMENT 'Rename to AzRefObjActualOrientation. The orientation of any one of the sides. GuessAz resolves to ActualAz.',
  `RefTripodDirectionMoved` varchar(100) DEFAULT NULL COMMENT 'Left or right and left adds right subtracts from azimuth. Should be an enum field.',
  `RefTripod1` float DEFAULT NULL COMMENT 'Allows user to directly enter a reading from tripod markers just so software subtracts difference. Negative values allowed to account for absolute difference.',
  `RefTripod2` float DEFAULT NULL COMMENT 'Allows user to directly enter a reading from tripod markers just so software subtracts difference. Negative values allowed to account for absolute difference.',
  `AzRefObjAdjAz` float DEFAULT NULL COMMENT 'Stores the tripod reading difference or allows direct entry of the adjustment from the reference object.',
  `AzRefObjLatLongPt1` varchar(100) DEFAULT NULL COMMENT 'For a while, I combined latlong in single fields in the DB. I want to standardize how I store it, to include a maximum decimal, so going to be separate lat / long and decimal(x.y) something like that. Check code for what I did because I have extensive notes on this in code but DB is behind. Pt1 to pt2 or pt2 to pt1. User still going to guess and we''ll snap initial guess to actual azimuth between the points for this calc.',
  `AzRefObjLatLongPt2` varchar(100) DEFAULT NULL,
  `Azimuth` float DEFAULT NULL COMMENT 'The actual azimuth we resolve to store in AWIM as the direction of the center of the photo. The answer.',
  `TZOffset` float DEFAULT NULL COMMENT 'I think this is hours',
  `MomentCapture` datetime DEFAULT NULL COMMENT 'UTC moment the photo was captured.',
  `MomentDB` datetime DEFAULT current_timestamp() COMMENT 'Maybe just the entered time in the DB? Not sure why I stored this.',
  `Basename` varchar(100) DEFAULT NULL COMMENT 'Whatever is generated by code, I want to keep it. I made this as human-readable as possible while remaining unique. Isn''t going to be the object unique ID, but I want to keep this as the AWIM standard unique ID as it''s set in code currently.',
  `Description` text DEFAULT NULL COMMENT 'Description of the value of the photo as an astronomical direction.',
  `Orientation` varchar(100) DEFAULT NULL COMMENT 'Should be enum. landscape or portrait.',
  `Tilt` float DEFAULT 0 COMMENT 'The rotation of the camera in the plane perpendicular to the direction camera faces. We still don''t calculate this and it''s assumed to be zero.',
  `Latitude` double DEFAULT NULL COMMENT 'I think these should be decimals, not doubles. Clearly split lat / long here.',
  `Longitude` double DEFAULT NULL COMMENT 'I think these should be decimals, not doubles. Clearly split lat / long here.',
  `DistanceFromCenter` float DEFAULT NULL COMMENT 'in meters. I want to convert all floats to appropriate decimals. I think this is distance from center of location where astronomical data is supposed to be calculated.',
  `TerrainElevation` float DEFAULT NULL COMMENT 'If known, the elevation of the Earth where photo was taken.',
  `PhotoAGL` float DEFAULT NULL COMMENT 'Above Ground Level',
  `PhotoMSL` float DEFAULT NULL COMMENT 'Mean Sea Level',
  `PhotoAGLDescription` text DEFAULT NULL COMMENT 'What held the camera above / below the ground? On a building? On a tripod? In a hole?',
  `RefArt` float DEFAULT NULL COMMENT 'Not sure what this is.',
  `RefAltDiff` float DEFAULT NULL COMMENT 'Not sure what this is either. Probably supposed to be RefArtDiff, but check if used at all.',
  `ArtSource` varchar(100) DEFAULT NULL COMMENT 'Almost always directly entered because gravity is measurable and reliable. Convert to enum.',
  `RefCelestialObj` varchar(100) DEFAULT NULL COMMENT 'Celestial object used to reference. Probably should FK to the bright_star_catalogue but that would exclude sun, moon, planets, so maybe not.',
  `RefPixelXY` varchar(100) DEFAULT NULL COMMENT 'Pixel location of the reference celestial object in the photo.',
  `Artifae` float DEFAULT NULL COMMENT 'Angle above the horizon. Commonly called altitude, but I prefer artifae as the arabic word to distinguish from the distance above ground type of altitude.',
  `awimTag` text DEFAULT NULL COMMENT 'JSON, so maybe should be longtext?',
  `photo_id` int(11) NOT NULL AUTO_INCREMENT COMMENT 'PK of course.',
  `Tags` text CHARACTER SET utf8mb4 COLLATE utf8mb4_bin DEFAULT NULL COMMENT 'JSON array format per ChatGPT suggestion ... I can make tags just another type of group in the photos_groups table right? Many to many and the groups enum would support that I think.',
  PRIMARY KEY (`photo_id`),
  KEY `photos_awim_locations_FK` (`LocationID`),
  CONSTRAINT `photos_awim_locations_FK` FOREIGN KEY (`LocationID`) REFERENCES `locations` (`loc_id`) ON UPDATE CASCADE
) ENGINE=InnoDB AUTO_INCREMENT=107 DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;
/*!40101 SET character_set_client = @saved_cs_client */;

--
-- Table structure for table `photos_groups`
--

DROP TABLE IF EXISTS `photos_groups`;
/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!40101 SET character_set_client = utf8mb4 */;
CREATE TABLE `photos_groups` (
  `GroupName` varchar(256) DEFAULT NULL,
  `GroupSlug` varchar(100) DEFAULT NULL,
  `GroupType` enum('clock','batch','glockenspiel') DEFAULT NULL,
  `group_id` int(11) NOT NULL AUTO_INCREMENT,
  PRIMARY KEY (`group_id`)
) ENGINE=InnoDB AUTO_INCREMENT=16 DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;
/*!40101 SET character_set_client = @saved_cs_client */;

--
-- Table structure for table `photos_groups_join`
--

DROP TABLE IF EXISTS `photos_groups_join`;
/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!40101 SET character_set_client = utf8mb4 */;
CREATE TABLE `photos_groups_join` (
  `GroupID` int(11) NOT NULL,
  `PhotoID` int(11) NOT NULL,
  `cpr_id` int(11) NOT NULL AUTO_INCREMENT,
  PRIMARY KEY (`cpr_id`),
  UNIQUE KEY `photo_grouping_unique` (`GroupID`,`PhotoID`)
) ENGINE=InnoDB AUTO_INCREMENT=204 DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;
/*!40101 SET character_set_client = @saved_cs_client */;

--
-- Table structure for table `shoot_recommended`
--

DROP TABLE IF EXISTS `shoot_recommended`;
/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!40101 SET character_set_client = utf8mb4 */;
CREATE TABLE `shoot_recommended` (
  `PhotoName` varchar(100) NOT NULL,
  `Description` varchar(4096) DEFAULT NULL,
  PRIMARY KEY (`PhotoName`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;
/*!40101 SET character_set_client = @saved_cs_client */;
/*!40103 SET TIME_ZONE=@OLD_TIME_ZONE */;

/*!40101 SET SQL_MODE=@OLD_SQL_MODE */;
/*!40014 SET FOREIGN_KEY_CHECKS=@OLD_FOREIGN_KEY_CHECKS */;
/*!40014 SET UNIQUE_CHECKS=@OLD_UNIQUE_CHECKS */;
/*!40101 SET CHARACTER_SET_CLIENT=@OLD_CHARACTER_SET_CLIENT */;
/*!40101 SET CHARACTER_SET_RESULTS=@OLD_CHARACTER_SET_RESULTS */;
/*!40101 SET COLLATION_CONNECTION=@OLD_COLLATION_CONNECTION */;
/*!40111 SET SQL_NOTES=@OLD_SQL_NOTES */;

-- Dump completed on 2026-12-18 20:59:53
